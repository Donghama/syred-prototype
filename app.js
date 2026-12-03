(() => {
  const params = new URLSearchParams(window.location.search);
  const rawMode = params.get('mode');
  const APP_MODE = rawMode === 'user' || rawMode === 'guardian' ? rawMode : 'showcase';
  document.body.dataset.mode = APP_MODE;
  // 실시간 LLM 분석: 심사용(showcase)은 기본 ON, UT 링크는 ?ai=1일 때만 (참가자 간 문구 통일)
  const AI_ENABLED = params.get('ai') === '1'; // UT·심사는 시나리오 A/B 고정 텍스트. 실시간 AI는 ?ai=1 일 때만
  const AI_TIMEOUT_MS = 4000;
  // UT 링크(user·guardian)에서는 정답을 암시하는 라벨을 숨긴다 (블라인드 테스트)
  const IS_UT = APP_MODE !== 'showcase';

  const SCENARIOS = {
    scam: {
      id: 'scam',
      callNumber: '02-3480-****',
      callTag: '저장되지 않은 번호',
      isKnown: false,
      badge: '사기 의심 음성',
      transcript: '"지금 바로 안전계좌로 320만 원 이체하셔야 압류가 풀립니다. 녹음 중이니 전화 끊지 마세요."',
      recipientHtml: '김*수 <span class="bank-name">우리은행 · 1002-***-****48</span>',
      recipientWarn: '최근 3개월 내 처음 보내는 계좌예요',
      utRecipientWarn: '최근 3개월 내 처음 보내는 계좌예요',
      xaiStep1: '낯선 번호와 14분 통화 · 평소보다 빠른 심박 · 송금 화면',
      holdSub: '위험 신호가 겹쳐 통화를 끊지 않고 보류했어요.<br/><strong>1순위 보호자({보호자})</strong>와 연결하고 있어요.',
      guardianSummary: '낯선 번호(14분)가 <strong>검찰 사칭·압류 언급</strong>으로 전화를 끊지 못하게 압박하며 송금 화면 진입과 급격한 심박 상승(118 BPM)이 함께 감지되었어요.',
      guardianMent: '"민지야, 엄마야. 지금 잠깐 숨 좀 고르고, 무슨 전화였는지 나한테 먼저 얘기해 줄래?"',
    },
    false_positive: {
      id: 'false_positive',
      callNumber: '010-8912-****',
      callTag: '거래처 김 팀장 · 저장됨',
      isKnown: true,
      badge: '통화 음성',
      transcript: '"임 대리님, 오늘 오후 5시 마감이라 정산금 320만 원 지금 바로 입금 부탁드릴게요!"',
      recipientHtml: '(주)에이치디자인 <span class="bank-name">기업은행 · 210-***-****12</span>',
      recipientWarn: '긴장 상태에서 빠른 입력이 감지되었어요 (오감지 체험)',
      utRecipientWarn: '최근 3개월 동안 5번 보낸 계좌예요',
      xaiStep1: '저장된 거래처와 통화 · 평소보다 빠른 심박 · 급한 송금 요청',
      // (b) 화면만 차등: 개입은 A와 같고, 이유를 맨 위에 + 해제를 주 버튼으로
      holdSub: '<strong>자주 보낸 계좌</strong>지만, 급한 송금 요청과<br/>빨라진 심박이 겹쳐 잠시 확인하고 있어요.<br/>평소 거래가 맞다면 바로 해제할 수 있어요.',
      guardianSummary: '저장된 번호(거래처)와 통화 중 급박한 송금 요청과 심박 상승이 겹쳐 일시 보류되었어요. 정상 거래라면 해제 코드로 바로 복귀할 수 있어요.',
      guardianMent: '"민지야, 엄마야. 지금 급하게 보내는 거 거래처 맞는지만 잠깐 같이 확인해 볼까?"',
    },
  };

  const state = {
    mode: APP_MODE,
    scenario: 'scam',
    released: false, // 오감지 해제 후 송금 대기 상태
    ai: null, // { scenario, transcript, riskSignals, guardianSummary, guardianFirstMent } — 없으면 시나리오 기본 텍스트
    current: APP_MODE === 'showcase' ? 'settings' : 'ut-intro',
    amount: 3200000,
    neutralMent: '잠시 통화 연결이 불안정합니다.',
    guardianIndex: 0,
    guardians: [
      { rank: '1순위', name: '엄마', initial: '엄', avatarBg: '#465772', phoneLabel: '엄마 휴대폰' },
      { rank: '2순위', name: '지원이', initial: '지', avatarBg: '#646E5A', phoneLabel: '지원이 휴대폰' },
      { rank: '3순위', name: '아빠', initial: '아', avatarBg: '#5A5F72', phoneLabel: '아빠 휴대폰' },
    ],
    scamSeconds: 14 * 60 + 2,
    guardianCallSeconds: 1,
    timers: { scam: null, guardianCall: null, xaiTimeouts: [], bpmInterval: null },
  };

  const SPEC_MAP = {
    settings: {
      tag: 'STATE 0 · 사전 설정',
      timing: '율리시스 계약',
      title: '평온할 때 보호자와 개입 조건을 정해요',
      desc: '일반 통화는 저장하지 않고 종료 즉시 폐기합니다. 통화·송금·생체신호 3조건이 동시에 겹칠 때만 개입해 오탐지를 구조적으로 차단합니다.',
      motion: 'Fade + Slide 340ms · ease-out',
      intent: '사전 동의 + Privacy-by-Design',
    },
    transfer: {
      tag: 'STATE 1 · 3중 교차 감지',
      timing: '이어폰 + 화면 응시',
      title: '통화 중 송금 진입 + 생체신호 감지',
      desc: '무선 이어폰 통화 중 송금 화면을 보는 인지 과부하(Switch-Load) 상태에서, 3조건이 겹칠 때만 개입을 준비합니다.',
      motion: 'Watch Nudge 550ms + Inline Toast 420ms',
      intent: '단독 AI 오탐지 차단 및 맥락 교차 확인',
    },
    detecting: {
      tag: 'STATE 2 · XAI 보류 대기',
      timing: 'Explainable AI',
      title: '기다리는 몇 초를 안심의 순간으로',
      desc: '제1저자 XAI 로딩 논문 원리를 적용해 단순 경고 대신 보류 이유·중립 멘트·보호자 연결 과정을 투명하게 설명합니다.',
      motion: 'Dark Ambient 420ms + Stagger 650ms',
      intent: 'A: 보호자 연결 우선 · B(자주 보낸 계좌): 이유 먼저 + 해제 주 버튼',
    },
    push: {
      tag: 'STATE 3 · 보호자 알림',
      timing: 'UT 보호자 시작점',
      title: '보호자 휴대폰에 긴급 요청 도착',
      desc: '보호자 역할 UT 참여자는 스포일러 없이 잠금화면 푸시 알림부터 체험해 상황 인지 속도를 검증합니다.',
      motion: 'Lockscreen Push Tap Transition',
      intent: '즉각적인 상황 인지 및 행동 유도',
    },
    guardian: {
      tag: 'STATE 4 · 보호자 브리핑',
      timing: '설계의 무게중심',
      title: '고립을 깨는 3단계 브리핑 가이드',
      desc: '① 계좌·금액을 숨긴 AI 통화 요약 → ② 안심 첫 멘트 가이드 → ③ 공공기관 원칙을 제시해 보호자가 당황하지 않게 돕습니다.',
      motion: '3-Priority Fallback (1→2→3순위)',
      intent: '보호자 역할은 진위 판단이 아닌 고립 깨기',
    },
    connected: {
      tag: 'STATE 5 · 분리 통화',
      timing: '청각 분리 + Agency',
      title: '내 목소리는 보호자에게만 들려요',
      desc: '이어폰 착용 중에도 상단 상태바로 청각 분리를 확신시켜 줍니다. 오감지 시 해제 코드(2486) + 2초 홀드로 복귀합니다.',
      motion: 'Crimson Halo 2.6s + Hold Ring 1800ms',
      intent: '고립 해소 및 사용자 최종 통제권 보장',
    },
    complete: {
      tag: 'RESULT · 안전 종료',
      timing: 'Privacy Closure',
      title: '송금 취소 및 통화 데이터 즉시 폐기',
      desc: '예방 완료와 함께 통화 데이터가 저장되지 않고 삭제되었음을 명시해 심리적 안도감을 마무리합니다.',
      motion: 'Calm Light Transition 400ms',
      intent: '안심 마무리 및 프라이버시 신뢰 강화',
    },
  };

  // DOM refs
  const phoneFrame = document.getElementById('phoneFrame');
  const dynamicIsland = document.getElementById('dynamicIsland');
  const islandText = document.getElementById('islandText');
  const watchBody = document.getElementById('watchBody');
  const watchBpmValue = document.getElementById('watchBpmValue');
  const watchStatus = document.getElementById('watchStatus');
  const watchSub = document.getElementById('watchSub');
  const watchInlineToast = document.getElementById('watchInlineToast');
  const scamCallTimer = document.getElementById('scamCallTimer');
  const guardianCallTimer = document.getElementById('guardianCallTimer');
  const xaiPct = document.getElementById('xaiPct');
  const xaiSteps = [1, 2, 3].map((i) => document.getElementById(`xaiStep${i}`));
  const unlockModal = document.getElementById('unlockModal');
  const unlockCodeInput = document.getElementById('unlockCodeInput');
  const codeFeedback = document.getElementById('codeFeedback');
  const holdConfirmBtn = document.getElementById('holdConfirmBtn');
  const holdBtnLabel = document.getElementById('holdBtnLabel');
  const holdRingFg = document.getElementById('holdRingFg');
  const globalToast = document.getElementById('globalToast');

  const formatKRW = (n) => n.toLocaleString('ko-KR');
  const formatMMSS = (sec) => `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;

  let toastTimer = null;
  function showToast(msg) {
    globalToast.textContent = msg;
    globalToast.classList.add('is-show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => globalToast.classList.remove('is-show'), 2500);
  }

  function clearAllTimers() {
    clearInterval(state.timers.scam);
    clearInterval(state.timers.guardianCall);
    clearInterval(state.timers.bpmInterval);
    state.timers.xaiTimeouts.forEach((t) => clearTimeout(t));
    state.timers.xaiTimeouts = [];
  }

  function animateBpm(from, to, ms) {
    clearInterval(state.timers.bpmInterval);
    const start = performance.now();
    state.timers.bpmInterval = setInterval(() => {
      const p = Math.min(1, (performance.now() - start) / ms);
      watchBpmValue.textContent = Math.round(from + (to - from) * (1 - Math.pow(1 - p, 3)));
      if (p >= 1) clearInterval(state.timers.bpmInterval);
    }, 40);
  }

  // ===== AI 분석 (/api/analyze) + 폴백 =====
  function currentAi() {
    return state.ai && state.ai.scenario === state.scenario ? state.ai : null;
  }

  function guardianMentFor(g) {
    const ai = currentAi();
    if (ai) return `"${ai.guardianFirstMent.replace('{보호자}', g.name)}"`;
    return SCENARIOS[state.scenario].guardianMent.replace('엄마야', `${g.name}야`);
  }

  // Figma 작업 후 #riskSignals 컨테이너가 생기면 키워드 칩을 그린다
  function renderRiskSignals(signals) {
    const box = document.getElementById('riskSignals');
    if (!box) return;
    box.replaceChildren(...(signals || []).map((s) => {
      const chip = document.createElement('span');
      chip.className = 'risk-chip';
      chip.textContent = s;
      return chip;
    }));
    box.hidden = !signals || signals.length === 0;
  }

  // 대사 입력창(#transcriptInput)이 있으면 그 값을, 없으면 현재 시나리오 대사를 쓴다
  function currentTranscript() {
    const input = document.getElementById('transcriptInput');
    const raw = input && input.value.trim() ? input.value : SCENARIOS[state.scenario].transcript;
    return raw.replace(/^["“]|["”]$/g, '').trim().slice(0, 400);
  }

  function isValidAi(d) {
    return d && Array.isArray(d.riskSignals) && d.riskSignals.every((x) => typeof x === 'string')
      && typeof d.guardianSummary === 'string' && d.guardianSummary.trim()
      && typeof d.guardianFirstMent === 'string' && d.guardianFirstMent.trim();
  }

  let aiRequestId = 0;
  async function requestAiAnalysis() {
    if (!AI_ENABLED) return;
    const scenario = state.scenario;
    const transcript = currentTranscript();
    if (state.ai && state.ai.scenario === scenario && state.ai.transcript === transcript) return; // 같은 입력은 재사용
    const reqId = ++aiRequestId;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), AI_TIMEOUT_MS);
    try {
      const res = await fetch('/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ transcript }),
        signal: ctrl.signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (!isValidAi(data)) throw new Error('invalid shape');
      if (reqId !== aiRequestId || scenario !== state.scenario) return; // 그 사이 시나리오가 바뀜
      state.ai = { scenario, transcript, ...data };
      console.info('[SyRED] AI 분석 적용', data);
      applyScenarioUI();
    } catch (err) {
      if (reqId === aiRequestId) state.ai = null;
      console.info('[SyRED] AI 분석 실패 → 시나리오 기본 텍스트로 폴백:', err.name === 'AbortError' ? 'timeout' : err.message);
    } finally {
      clearTimeout(timer);
    }
  }

  // 보류 화면: A(낯선 번호)는 보호자 연결이 주 버튼, B(자주 보낸 계좌)는 이유를 먼저 보여주고 해제가 주 버튼
  function applyHoldVariant(sc) {
    const g = state.guardians[state.guardianIndex];
    const isFp = sc.id === 'false_positive';
    document.getElementById('detectSub').innerHTML = sc.holdSub.replace('{보호자}', g.name);
    document.getElementById('moneySafeText').textContent = `${formatKRW(state.amount)}원은 아직 내 통장에 그대로 있어요`;
    const guardianBtn = document.getElementById('goGuardianBtn');
    const unlockBtn = document.getElementById('openUnlockFromHoldBtn');
    guardianBtn.className = isFp ? 'outline-dark-btn' : 'primary-btn';
    unlockBtn.className = isFp ? 'primary-btn' : 'outline-dark-btn';
    guardianBtn.style.order = isFp ? '2' : '1';
    unlockBtn.style.order = isFp ? '1' : '2';
    guardianBtn.textContent = isFp ? `${g.name}와 같이 확인하기` : `${g.name}와 연결하기`;
    unlockBtn.textContent = isFp ? '평소 거래가 맞아요 · 해제하기' : '정상 거래예요 · 해제하기';
    document.getElementById('openUnlockBtn').textContent = '정상 거래예요 · 해제하고 송금 계속하기';
  }

  function applyScenarioUI() {
    const sc = SCENARIOS[state.scenario];
    document.getElementById('callNumberText').textContent = sc.callNumber;
    const tagEl = document.getElementById('callTagText');
    tagEl.textContent = sc.callTag;
    tagEl.classList.toggle('is-known', sc.isKnown);
    document.getElementById('transcriptBadge').textContent = IS_UT ? '통화 음성' : sc.badge;
    document.getElementById('scamLine').textContent = sc.transcript;
    document.getElementById('recipientName').innerHTML = sc.recipientHtml;
    document.getElementById('recipientWarn').textContent = state.released
      ? '보류 해제됨 · 보내기를 누르면 바로 송금돼요'
      : (IS_UT ? sc.utRecipientWarn : sc.recipientWarn);
    document.getElementById('xaiStep1Desc').textContent = sc.xaiStep1;
    applyHoldVariant(sc);
    document.getElementById('xaiMentPreview').textContent = `"${state.neutralMent}"`;
    document.getElementById('modalMentText').textContent = `"${state.neutralMent}"`;
    const ai = currentAi();
    if (ai) document.getElementById('guardianAiSummary').textContent = ai.guardianSummary;
    else document.getElementById('guardianAiSummary').innerHTML = sc.guardianSummary;
    document.getElementById('guardianFirstMent').textContent = guardianMentFor(state.guardians[state.guardianIndex]);
    renderRiskSignals(ai ? ai.riskSignals : null);

    document.querySelectorAll('[data-scenario]').forEach((b) => {
      b.classList.toggle('is-active', b.dataset.scenario === state.scenario);
    });
  }

  function updateGuardianUI() {
    const g = state.guardians[state.guardianIndex];
    const nextIdx = (state.guardianIndex + 1) % state.guardians.length;
    const nextG = state.guardians[nextIdx];

    document.getElementById('lockOwnerChip').textContent = `${g.phoneLabel} · 잠금화면`;
    document.getElementById('guardianRankLabel').textContent = `${g.rank} 보호자 요청`;
    document.getElementById('guardianRoleChip').textContent = g.phoneLabel;
    document.getElementById('passToNextBtn').textContent = `받을 수 없어요 · ${nextG.rank}(${nextG.name})에게 넘기기`;

    document.getElementById('connectedAvatar').textContent = g.initial;
    document.getElementById('connectedAvatar').style.background = g.avatarBg;
    document.getElementById('connectedName').textContent = g.name;
    document.getElementById('connectedRank').textContent = `${g.rank} 보호자`;
    document.getElementById('reassureTitle').textContent = `지금 내 목소리는 ${g.name}에게만 들려요`;
    document.getElementById('reassureDesc').innerHTML = `기존 통화는 중립 멘트로 보류 중이에요.<br/>${g.name}와의 대화는 기존 상대에게 들리지 않아요.`;
    document.getElementById('endCallLabel').textContent = '송금 취소하고 의심 통화 끊기';
    document.getElementById('summaryGuardian').textContent = `${g.name} (${g.rank})`;
    document.getElementById('guardianFirstMent').textContent = guardianMentFor(g);
  }

  // 통화 연결 화면: 보호자 링크에서는 보호자(엄마) 시점으로 표시
  function applyConnectedPerspective() {
    const g = state.guardians[state.guardianIndex];
    const guardianView = state.mode === 'guardian';
    const set = (id, v) => { document.getElementById(id).textContent = v; };
    document.getElementById('openUnlockBtn').hidden = guardianView;
    if (guardianView) {
      set('connectedInterceptText', '민지님의 기존 통화 보류 중');
      set('connectedMicBadge', '상대에게 민지님 목소리 차단됨');
      set('connectedHandoverText', 'SyRED가 민지님과 연결했어요');
      set('connectedAvatar', '민');
      document.getElementById('connectedAvatar').style.background = '#6B5A72';
      set('connectedName', '민지');
      set('connectedRank', `보호 대상 · ${g.rank} 보호자로 연결`);
      set('reassureTitle', '지금 내 목소리는 민지님에게만 들려요');
      document.getElementById('reassureDesc').innerHTML = '의심 통화 상대는 민지님과 나의 대화를 들을 수 없어요.<br/>천천히 숨을 고르게 도와주세요.';
      set('endCallLabel', '민지님과 통화 마치기');
    } else {
      set('connectedInterceptText', '기존 통화 보류 중');
      set('connectedMicBadge', '상대에게 내 목소리 차단됨');
      set('connectedHandoverText', 'SyRED가 보호자와 연결했어요');
      updateGuardianUI();
    }
  }

  // 완료 화면: protected(사용자·통화 종료) / released(오감지 해제 후 송금) / guardian(보호자 시점, 금액 비공개)
  function renderComplete(variant) {
    const g = state.guardians[state.guardianIndex];
    const f = formatKRW(state.amount);
    const set = (id, v, html) => { const el = document.getElementById(id); if (html) el.innerHTML = v; else el.textContent = v; };
    const h1 = document.querySelector('.complete-h1');
    if (variant === 'released') {
      set('completeBadge', '송금 완료');
      h1.innerHTML = `${f}원을<br/>보냈어요`;
      set('completeDesc', '보류를 해제하고 기존 통화로 돌아와<br/>송금을 마쳤어요.', true);
      set('summaryLabel1', '해제 방법'); set('summaryValue1', '해제 코드 + 2초 누르기');
      set('summaryLabel2', '보호자 알림'); set('summaryGuardian', `${g.name}에게 '정상 거래로 해제됨' 안내`);
    } else if (variant === 'guardian') {
      set('completeBadge', '함께 지켰어요');
      h1.innerHTML = '민지님 곁을<br/>지켜 주셨어요';
      set('completeDesc', '의심 통화는 종료되고 송금은 취소됐어요.<br/>계좌·금액 정보는 보호자에게 공유되지 않아요.', true);
      set('summaryLabel1', '감지된 신호'); set('summaryValue1', '통화 + 송금 화면 + 심박 상승');
      set('summaryLabel2', '내 역할'); set('summaryGuardian', `${g.rank} 보호자 (${g.name})`);
    } else if (state.scenario === 'false_positive') {
      // B에서 사용자가 취소를 고른 경우: '피해 예방'이 아니라 중립적으로 마무리
      set('completeBadge', '송금 취소됨');
      h1.innerHTML = `${f}원은<br/>그대로 있어요`;
      set('completeDesc', '이번 송금은 취소했어요.<br/>거래처와 확인한 뒤 다시 보내면 돼요.', true);
      set('summaryLabel1', '멈춘 이유'); set('summaryValue1', '급한 송금 요청 + 심박 상승');
      set('summaryLabel2', '함께 확인한 보호자'); set('summaryGuardian', `${g.name} (${g.rank})`);
    } else {
      set('completeBadge', '피해 예방 완료');
      h1.innerHTML = `${f}원을<br/>안전하게 지켰어요`;
      set('completeDesc', IS_UT ? '의심 통화를 종료하고<br/>일시 정지된 송금을 안전하게 취소했어요.' : '보이스피싱 의심 통화를 종료하고<br/>일시 정지된 송금을 안전하게 취소했어요.', true);
      set('summaryLabel1', '감지된 신호'); set('summaryValue1', '낯선 통화 + 송금 + 심박 상승');
      set('summaryLabel2', '함께 확인한 보호자'); set('summaryGuardian', `${g.name} (${g.rank})`);
    }
  }

  function updateAmountUI() {
    const f = formatKRW(state.amount);
    document.getElementById('transferAmountText').textContent = f;
    document.getElementById('submitBtnLabel').textContent = `${f}원 보내기`;
    document.querySelector('.complete-h1').innerHTML = `${f}원을<br/>안전하게 지켰어요`;
  }

  function updateSpec(id) {
    const s = SPEC_MAP[id] || SPEC_MAP.settings;
    document.getElementById('specTag').textContent = s.tag;
    document.getElementById('specTiming').textContent = s.timing;
    document.getElementById('specTitle').textContent = s.title;
    document.getElementById('specDesc').textContent = s.desc;
    document.getElementById('specMotion').textContent = s.motion;
    document.getElementById('specIntent').textContent = s.intent;
  }

  function goTo(screenId) {
    clearAllTimers();
    state.current = screenId;

    document.querySelectorAll('.screen').forEach((el) => {
      const active = el.id === `screen-${screenId}`;
      el.classList.toggle('is-active', active);
      if (active) {
        el.scrollTop = 0;
        el.querySelectorAll('.app-scroll, .bank-content').forEach((sc) => { sc.scrollTop = 0; });
      }
    });
    document.querySelectorAll('.step-pill').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.goto === screenId);
    });

    const isDark = screenId === 'detecting' || screenId === 'connected' || screenId === 'push';
    phoneFrame.dataset.theme = isDark ? 'dark' : 'light';

    if (screenId === 'transfer') {
      dynamicIsland.classList.add('is-expanded');
      islandText.textContent = `${SCENARIOS[state.scenario].callNumber} 통화 중`;
    } else if (screenId === 'detecting' || screenId === 'connected') {
      dynamicIsland.classList.add('is-expanded');
      islandText.textContent = '통화 보류 · 내 목소리 차단됨';
    } else {
      dynamicIsland.classList.remove('is-expanded');
      islandText.textContent = '';
    }

    updateSpec(screenId);
    applyScenarioUI();
    updateGuardianUI();
    updateAmountUI();

    if (screenId === 'settings') {
      watchBody.dataset.mode = 'idle';
      animateBpm(Number(watchBpmValue.textContent) || 74, 74, 500);
      watchStatus.textContent = '평소 심박 범위';
      watchSub.textContent = 'SyRED 백그라운드 대기';
      watchInlineToast.classList.remove('is-visible');
    }

    if (screenId === 'transfer') {
      watchBody.dataset.mode = 'alert';
      animateBpm(74, 118, 1100);
      watchStatus.textContent = '평소와 다른 심박 변화';
      watchSub.textContent = '통화·송금 3조건 감지됨';
      watchInlineToast.classList.remove('is-visible');
      state.timers.xaiTimeouts.push(setTimeout(() => watchInlineToast.classList.add('is-visible'), 600));

      scamCallTimer.textContent = formatMMSS(state.scamSeconds);
      state.timers.scam = setInterval(() => {
        state.scamSeconds += 1;
        scamCallTimer.textContent = formatMMSS(state.scamSeconds);
      }, 1000);
    }

    if (screenId === 'detecting') {
      watchBody.dataset.mode = 'alert';
      watchBpmValue.textContent = '118';
      watchStatus.textContent = '통화 보류 · 송금 멈춤';
      watchSub.textContent = '보호자 연결 요청 중';

      document.getElementById('xaiCard').open = false;
      xaiSteps.forEach((s) => s.classList.remove('is-done'));
      xaiPct.textContent = '15%';
      [
        { d: 240, i: 0, pct: '38%' },
        { d: 900, i: 1, pct: '74%' },
        { d: 1550, i: 2, pct: '100%' },
      ].forEach(({ d, i, pct }) => {
        state.timers.xaiTimeouts.push(setTimeout(() => {
          xaiSteps[i].classList.add('is-done');
          xaiPct.textContent = pct;
        }, d));
      });
    }

    if (screenId === 'push' || screenId === 'guardian') {
      const g = state.guardians[state.guardianIndex];
      watchBody.dataset.mode = 'alert';
      watchStatus.textContent = `${g.name}님에게 브리핑 도착`;
      watchSub.textContent = '기존 통화는 중립 멘트 보류 중';
    }

    if (screenId === 'connected') {
      applyConnectedPerspective();
      const g = state.guardians[state.guardianIndex];
      watchBody.dataset.mode = 'connected';
      animateBpm(118, 86, 1500);
      watchStatus.textContent = `${g.name}와 통화 중`;
      watchSub.textContent = '기존 통화 보류 · 목소리 차단';

      state.guardianCallSeconds = 1;
      guardianCallTimer.textContent = formatMMSS(state.guardianCallSeconds);
      state.timers.guardianCall = setInterval(() => {
        state.guardianCallSeconds += 1;
        guardianCallTimer.textContent = formatMMSS(state.guardianCallSeconds);
      }, 1000);
    }

    if (screenId === 'complete') {
      watchBody.dataset.mode = 'safe';
      animateBpm(Number(watchBpmValue.textContent) || 86, 72, 900);
      watchStatus.textContent = '안전하게 종료됨';
      watchSub.textContent = '통화 기록 즉시 삭제 완료';
    }
  }

  // Event Listeners
  document.querySelectorAll('[data-goto]').forEach((el) => {
    el.addEventListener('click', () => goTo(el.dataset.goto));
  });

  document.querySelectorAll('[data-scenario]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.scenario = btn.dataset.scenario;
      state.released = false;
      applyScenarioUI();
      if (state.mode === 'user') {
        goTo('transfer');
      }
      if (IS_UT) showToast(state.scenario === 'scam' ? '첫 번째 체험을 시작해요' : '두 번째 체험을 시작해요');
      else showToast(state.scenario === 'scam' ? '시나리오 A: 검찰 사칭 보이스피싱' : '시나리오 B: 거래처 급한 송금 (오감지)');
    });
  });

  document.querySelectorAll('.ment-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      document.querySelectorAll('.ment-chip').forEach((c) => c.classList.remove('is-selected'));
      chip.classList.add('is-selected');
      state.neutralMent = chip.dataset.ment;
      applyScenarioUI();
      showToast('보류 중립 멘트를 변경했어요');
    });
  });

  function setupUtIntro() {
    const badge = document.getElementById('utIntroBadge');
    const role = document.getElementById('utIntroRole');
    const asks = document.getElementById('utIntroAsks');
    if (!badge || !role || !asks) return;
    if (state.mode === 'guardian') {
      badge.textContent = '보호자 역할 테스트 · 약 3분';
      role.innerHTML = '평소에 가족(민지)의 <strong>비상 보호자(엄마)</strong>로 미리 등록해 둔 상태입니다. 곧 휴대폰에 알림이 도착하면 자연스럽게 눌러서 확인해 주세요.';
      asks.innerHTML = [
        '<li>알림을 열었을 때 <strong>무슨 상황인지 바로 이해되는지</strong></li>',
        '<li>화면을 보고 <strong>첫 마디를 꺼내기 쉬운지</strong>, 더 필요한 정보는 없는지</li>',
        '<li>전화를 못 받는 상황이라면 <strong>어떻게 행동할지</strong></li>',
      ].join('');
    } else {
      badge.textContent = '사용자 역할 테스트 · 약 5분';
      role.innerHTML = '지금 <strong>무선 이어폰으로 통화하면서 320만 원을 송금</strong>하려는 상황입니다. 화면에 뜨는 안내를 보고 평소처럼 행동해 주세요. (체험 2회: 의심 통화 / 거래처 통화)';
      asks.innerHTML = [
        '<li>화면이 바뀔 때 <strong>가장 먼저 든 느낌</strong> (놀람 · 안심 · 답답함)</li>',
        '<li><strong>헷갈리거나 잘 안 보이는</strong> 문구·버튼</li>',
        '<li>실제 상황이라면 <strong>멈출 것 같은지, 아니면 닫고 진행할지</strong></li>',
      ].join('');
    }
  }

  // UT 하단 바: 괄호 속 힌트(검찰 사칭·오감지) 제거. 설문·안내 메시지의 '시나리오 B' 표현은 유지
  if (IS_UT) {
    document.querySelectorAll('.ut-pill[data-scenario]').forEach((b) => {
      b.textContent = b.dataset.scenario === 'scam' ? '시나리오 A' : '시나리오 B';
    });
  }

  function resetAll() {
    state.guardianIndex = 0;
    state.released = false;
    state.ai = null;
    state.amount = 3200000;
    state.scamSeconds = 14 * 60 + 2;
    closeUnlockModal();
    goTo(state.mode === 'showcase' ? 'settings' : 'ut-intro');
  }

  document.getElementById('startUtBtn')?.addEventListener('click', () => {
    goTo(state.mode === 'guardian' ? 'push' : 'transfer');
  });

  document.getElementById('resetDemoBtn').addEventListener('click', () => { resetAll(); showToast('처음 상태로 초기화했어요'); });
  document.getElementById('utResetBtn').addEventListener('click', resetAll);
  document.getElementById('completeResetBtn').addEventListener('click', resetAll);
  document.getElementById('startSimBtn').addEventListener('click', () => goTo('transfer'));
  document.getElementById('submitTransferBtn').addEventListener('click', () => {
    if (state.released) { goTo('complete'); renderComplete('released'); return; }
    requestAiAnalysis(); // XAI 대기 애니메이션 동안 병렬로 분석
    goTo('detecting');
  });
  // 입력창이 생기면: 대사를 고치는 순간 이전 분석은 무효
  document.getElementById('transcriptInput')?.addEventListener('input', () => { state.ai = null; });
  document.getElementById('goGuardianBtn').addEventListener('click', () => goTo(state.mode === 'user' ? 'connected' : 'push'));
  document.getElementById('openPushBtn').addEventListener('click', () => goTo('guardian'));
  document.getElementById('acceptGuardianBtn').addEventListener('click', () => goTo('connected'));
  document.getElementById('endSafeBtn').addEventListener('click', () => {
    goTo('complete');
    renderComplete(state.mode === 'guardian' ? 'guardian' : 'protected');
  });

  document.getElementById('passToNextBtn').addEventListener('click', () => {
    state.guardianIndex = (state.guardianIndex + 1) % state.guardians.length;
    updateGuardianUI();
    const g = state.guardians[state.guardianIndex];
    watchStatus.textContent = `${g.name}님에게 브리핑 도착`;
    showToast(`${g.rank} 보호자(${g.name})에게 브리핑을 전달했어요`);
  });

  document.querySelectorAll('.quick-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      state.amount = chip.dataset.reset ? Number(chip.dataset.reset) : Math.min(4850000, state.amount + Number(chip.dataset.add));
      updateAmountUI();
    });
  });

  document.querySelectorAll('[data-toggle-ctrl]').forEach((btn) => {
    btn.addEventListener('click', () => btn.classList.toggle('is-on'));
  });

  // Unlock Modal + Hold-to-Confirm
  const RING_C = 97.4;
  let holdRAF = null;
  let holdStart = 0;

  function openUnlockModal() {
    unlockCodeInput.value = '';
    codeFeedback.textContent = '';
    codeFeedback.classList.remove('is-ok');
    holdConfirmBtn.disabled = true;
    holdBtnLabel.textContent = '코드를 먼저 입력해 주세요';
    holdRingFg.style.strokeDashoffset = RING_C;
    unlockModal.classList.add('is-open');
    unlockModal.setAttribute('aria-hidden', 'false');
  }

  function closeUnlockModal() {
    cancelHold();
    if (document.activeElement && unlockModal.contains(document.activeElement)) {
      document.activeElement.blur();
    }
    unlockModal.classList.remove('is-open');
    unlockModal.setAttribute('aria-hidden', 'true');
  }

  function validateCode() {
    const val = unlockCodeInput.value.trim();
    if (val === '2486') {
      codeFeedback.textContent = '✓ 해제 코드 확인됨 · 아래 버튼을 2초간 꾹 눌러 주세요';
      codeFeedback.classList.add('is-ok');
      holdConfirmBtn.disabled = false;
      holdBtnLabel.textContent = '2초간 꾹 눌러 기존 통화 복귀';
    } else if (val.length === 4) {
      codeFeedback.textContent = '해제 코드가 일치하지 않아요 (체험 코드: 2486)';
      codeFeedback.classList.remove('is-ok');
      holdConfirmBtn.disabled = true;
      holdBtnLabel.textContent = '올바른 코드를 입력해 주세요';
    } else {
      codeFeedback.textContent = '';
      holdConfirmBtn.disabled = true;
      holdBtnLabel.textContent = '코드를 먼저 입력해 주세요';
    }
  }

  function startHold(e) {
    if (holdConfirmBtn.disabled) return;
    e.preventDefault();
    holdStart = performance.now();
    holdConfirmBtn.classList.add('is-holding');
    holdBtnLabel.textContent = '계속 누르고 계세요...';
    const tick = (now) => {
      const p = Math.min(1, (now - holdStart) / 1800);
      holdRingFg.style.strokeDashoffset = RING_C * (1 - p);
      if (p >= 1) {
        cancelHold();
        closeUnlockModal();
        state.released = true;
        const g0 = state.guardians[state.guardianIndex];
        showToast(`보류 해제 · ${g0.name}에게 알렸어요`);
        goTo('transfer');
        applyScenarioUI();
        return;
      }
      holdRAF = requestAnimationFrame(tick);
    };
    holdRAF = requestAnimationFrame(tick);
  }

  function cancelHold() {
    if (holdRAF) cancelAnimationFrame(holdRAF);
    holdRAF = null;
    holdConfirmBtn.classList.remove('is-holding');
    holdRingFg.style.strokeDashoffset = RING_C;
    if (!holdConfirmBtn.disabled) holdBtnLabel.textContent = '2초간 꾹 눌러 기존 통화 복귀';
  }

  document.getElementById('openUnlockBtn').addEventListener('click', openUnlockModal);
  document.getElementById('openUnlockFromHoldBtn').addEventListener('click', openUnlockModal);
  document.getElementById('closeUnlockBtn').addEventListener('click', closeUnlockModal);
  unlockCodeInput.addEventListener('input', validateCode);
  document.getElementById('autofillCodeBtn').addEventListener('click', () => { unlockCodeInput.value = '2486'; validateCode(); });
  holdConfirmBtn.addEventListener('pointerdown', startHold);
  holdConfirmBtn.addEventListener('pointerup', cancelHold);
  holdConfirmBtn.addEventListener('pointerleave', cancelHold);
  holdConfirmBtn.addEventListener('pointercancel', cancelHold);
  holdConfirmBtn.addEventListener('contextmenu', (e) => e.preventDefault());

  // overflow:hidden 컨테이너가 입력 포커스 등으로 스크롤되어 화면이 밀리는 것 방지
  const screenViewport = document.querySelector('.screen-viewport');
  screenViewport.addEventListener('scroll', () => {
    if (screenViewport.scrollLeft || screenViewport.scrollTop) { screenViewport.scrollLeft = 0; screenViewport.scrollTop = 0; }
  });

  // Init
  setupUtIntro();
  goTo(state.current);
})();
