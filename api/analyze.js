// POST /api/analyze — 의심 통화 대사를 받아 보호자 브리핑용 JSON을 돌려준다.
// 실패하면 4xx/5xx를 돌려주고, 클라이언트(app.js)가 기존 시나리오 A/B 텍스트로 폴백한다.
import Anthropic from '@anthropic-ai/sdk';

const MAX_INPUT_CHARS = 400;

// 클라이언트 쪽 제한(4s)보다 짧게: 늦은 응답이 함수에 매달려 있지 않도록
const client = new Anthropic({ timeout: 3500, maxRetries: 0 });

const SYSTEM_PROMPT = `너는 보이스피싱 개입 서비스 SyRED의 분석기다.
사용자(민지)가 통화 중 송금 화면에 들어갔고, 통화·송금·생체신호가 동시에 감지되어 통화가 보류되었다.
아래 통화 대사를 보고, 보호자(가족·친구)에게 보낼 최소 브리핑을 만든다.

원칙
- 보호자의 역할은 사기 여부를 판정하는 것이 아니라 민지의 고립을 깨는 것이다. 단정하지 말고 상황만 전한다.
- 계좌번호, 금액, 전화번호, 은행명 등 금융·식별 정보는 절대 쓰지 않는다. 입력에 있어도 옮기지 않는다.
- 정상 거래처럼 보이면(오감지 가능성) 겁주지 말고 "함께 확인" 톤으로 쓴다.

출력 필드
- riskSignals: 대사에 나타난 압박·고립 신호를 짧은 한국어 키워드로 0~5개 (예: "기관 사칭", "통화 유지 강요", "긴급 송금 요구", "비밀 유지 요구"). 없으면 빈 배열.
- guardianSummary: 보호자가 3초 안에 상황을 파악할 수 있는 2문장 요약. 합쳐서 120자 이내. 존댓말.
- guardianFirstMent: 보호자가 민지에게 건넬 첫 마디 한 문장. 반드시 "민지야, {보호자}야."로 시작하고, 다그치지 않고 숨을 고르게 하는 말투. 큰따옴표 없이.`;

const OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    riskSignals: { type: 'array', items: { type: 'string' } },
    guardianSummary: { type: 'string' },
    guardianFirstMent: { type: 'string' },
  },
  required: ['riskSignals', 'guardianSummary', 'guardianFirstMent'],
  additionalProperties: false,
};

// Privacy-by-Design: 모델에 보내기 전과 받은 뒤 모두 금융·식별 정보를 가린다
export function maskSensitive(text) {
  return String(text)
    .replace(/\d[\d,.\s]*\s*(억|천만|백만|만|천)?\s*원/g, '[금액]')
    .replace(/\d+\s*(억|천만|백만|만)\b/g, '[금액]')
    .replace(/\d[\d\-*\s]{5,}\d/g, '[번호]')
    .replace(/(국민|신한|우리|하나|농협|기업|카카오|토스|케이|새마을|우체국|수협|SC제일|씨티)\s*(은행|뱅크)?/g, '[은행]');
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'method_not_allowed' });
  }

  if (!process.env.ANTHROPIC_API_KEY) {
    console.error('[analyze] ANTHROPIC_API_KEY is not set — client will fall back to preset text');
    return res.status(503).json({ error: 'not_configured' });
  }

  const transcript = typeof req.body?.transcript === 'string' ? req.body.transcript.trim() : '';
  if (!transcript || transcript.length > MAX_INPUT_CHARS) {
    return res.status(400).json({ error: 'invalid_transcript' });
  }

  try {
    const response = await client.beta.messages.create({
      model: 'claude-opus-5-5',
      max_tokens: 2048,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: {
        effort: 'low',
        format: { type: 'json_schema', schema: OUTPUT_SCHEMA },
      },
      system: SYSTEM_PROMPT,
      messages: [{ role: 'user', content: `통화 대사:\n${maskSensitive(transcript)}` }],
    });

    if (response.stop_reason !== 'end_turn') {
      return res.status(502).json({ error: 'incomplete', stop_reason: response.stop_reason });
    }

    const textBlock = response.content.find((b) => b.type === 'text');
    const data = JSON.parse(textBlock?.text ?? '');

    return res.status(200).json({
      riskSignals: data.riskSignals.slice(0, 5).map((s) => maskSensitive(s).slice(0, 20)),
      guardianSummary: maskSensitive(data.guardianSummary).slice(0, 200),
      guardianFirstMent: maskSensitive(data.guardianFirstMent).slice(0, 120),
    });
  } catch (error) {
    if (error instanceof Anthropic.AuthenticationError) {
      console.error('[analyze] API key missing or invalid');
      return res.status(503).json({ error: 'not_configured' });
    }
    if (error instanceof Anthropic.RateLimitError) {
      return res.status(429).json({ error: 'rate_limited' });
    }
    if (error instanceof Anthropic.APIConnectionTimeoutError) {
      return res.status(504).json({ error: 'timeout' });
    }
    if (error instanceof Anthropic.APIError) {
      console.error('[analyze] API error', error.status, error.message);
      return res.status(502).json({ error: 'upstream_error' });
    }
    if (error instanceof SyntaxError) {
      return res.status(502).json({ error: 'bad_output' });
    }
    console.error('[analyze] unexpected', error);
    return res.status(500).json({ error: 'internal' });
  }
}
