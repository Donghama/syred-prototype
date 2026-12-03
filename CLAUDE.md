# SyRED Interactive Prototype — Claude Code Guide

## Project Overview
SyRED ("우리 사이에 빨간불이 들어왔다") is an AI-assisted voice phishing intervention mobile web prototype designed for KakaoBank AI Product Designer portfolio & 5-person Think-Aloud UT.

- **Core Problem**: 보이스피싱 피해는 속아서가 아니라, 혼자여서(고립) 일어난다.
- **Core Solution**: 통화 + 송금 화면 + 생체신호(심박/타자속도) 3중 교차 감지 시, 통화를 끊지 않고 중립 멘트로 보류 → XAI 대기 안내 → 1~3순위 보호자 자동 연결로 고립을 깬다.
- **Privacy-by-Design**: 평소엔 백그라운드 감지, 위험이 없는 일반 통화는 통화 종료 즉시 내용 삭제. 보호자에게도 계좌·금액은 비공개.

## Architecture (Zero-Build Static App)
- `index.html`: iPhone 390×812 viewport + Apple Watch companion + Showcase Spec Card + 7 screens (`settings`, `transfer`, `detecting`, `push`, `guardian`, `connected`, `complete`) + `unlockModal`
- `styles.css`: SyRED coral (`#F25461`), dark crimson call glow, Pretendard typography, `cubic-bezier(0.22, 1, 0.36, 1)` transitions, blind UT mode CSS overrides (`body[data-mode="user"|"guardian"]`)
- `app.js`: State machine, 3 URL modes, Scenario A (검찰 사칭) & B (거래처 오감지), 1→2→3순위 보호자 폴백, Hold-to-Confirm (`2486` + 1.8s SVG ring)

## URL Modes
- `?mode=showcase` (default): Full reviewer/portfolio showcase (Stepper + Watch + Spec Card + Scenario A/B)
- `?mode=user`: Blind UT mode for User-role participants (hides header/spec/watch, starts at `transfer`, minimal A/B switcher below phone)
- `?mode=guardian`: Blind UT mode for Guardian-role participants (hides header/spec/watch, starts at lockscreen `push` → `guardian` briefing → `connected`)

## Live AI Analysis (`/api/analyze`)
- `api/analyze.js` (Vercel Node function, `@anthropic-ai/sdk`, `claude-opus-5-5`, effort `low`, JSON schema output, server-side refusal fallback) returns `{ riskSignals[], guardianSummary, guardianFirstMent }`. `guardianFirstMent` starts with `"민지야, {보호자}야."`; the client substitutes the guardian name.
- Enabled only with `?ai=1` (any mode). Default = scenario A/B preset text everywhere, so no API key is needed for UT or showcase.
- Trigger: tapping "보내기" on S1, in parallel with the XAI waiting animation.
- Fallback: any error / non-200 / invalid shape / >4s → preset SCENARIOS A/B text. Logged to console as `[SyRED] AI 분석 실패 → 폴백`.
- Privacy: `maskSensitive()` strips amounts, account/phone numbers, bank names before sending and after receiving.
- Requires `ANTHROPIC_API_KEY` as a Vercel env var; without it the function returns 503 and the app silently falls back.
- UI hooks awaiting Figma: `#transcriptInput` (editable transcript on S1; editing invalidates the previous result) and `#riskSignals` (chips rendered as `.risk-chip`).

## Local Preview & Deploy
```bash
python3 -m http.server 8765
# Deploy directly to Vercel:
npx vercel --prod
```

## Good Next Tasks for Claude Code
1. Add Figma UI for `#transcriptInput` and `#riskSignals`.
2. Add Web Audio API subtle hold-tone / haptic-like feedback during Hold-to-Confirm.
3. Sync Hi-Fi visual updates from Figma (`fileKey: fvZFktvASRBRQaDAlxGM3B`).
