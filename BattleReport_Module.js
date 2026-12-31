/* BattleReport_Module.js - Structured battle fact projection and narration. */

(() => {
  'use strict';

  const root = typeof globalThis !== 'undefined' ? globalThis : window;
  const runtime = root.__LWCS_BATTLE_RUNTIME__;
  if (!runtime || runtime.version !== '7.3-R6.3') {
    throw new Error(`battle_report_runtime_version_mismatch:${runtime?.version || 'missing'}`);
  }

  const visibilityModes = Object.freeze(['PLAYER', 'REVIEW', 'DEVELOPER']);
  const reportSchemaVersion = 'BattleReportDtoV2';
  const reportTermDictionaryVersion = 'ReportTermDictionaryV1';
  const reportTermDictionary = Object.freeze({
    schemaVersion: reportTermDictionaryVersion,
    playerTerms: Object.freeze([
      '目标推进',
      '观察收益',
      '生存底线',
      '资源余量',
      '阈值过量',
      '数字来源',
    ]),
    forbiddenPlayerTerms: Object.freeze([
      'HEPP',
      'Pareto',
      'objectiveUtility',
      'candidateId',
      'routeKey',
      'dependencyKey',
      'rawDecision',
      'scoreAudit',
    ]),
  });
  const reportAuditAttestations = new WeakMap();
  /* 战报可见性（T26 第 2 批起；11-18 用户拍板）：
     engagementTerms（交手约定）：'PUBLIC' 双方公示（11-18 用户拍板维持公示：约定当众说定）| 'OWN_SIDE' 只公示我方单位的约定。
     enemyReasoning（敌方出招推导给玩家看到什么程度）：'HIDDEN_UNTIL_END'（11-18 用户拍板，默认；原话「战中意图也不该看吧」）
       战斗进行中敌方的意图、推导、自估胜算（含档位）玩家一概看不到，只看动作和结果，没被我方看破的佯装也只看到摆出蓄力的架势；
       战斗结束后在判定依据里全部解锁 | 'INTENT_UNTIL_END' 战中只给意图 | 'FULL' 一直可见 | 'INTENT_ONLY' 始终只给意图。
     给 AI 的那一套不走这里（11-18 用户拍板「AI 能看敌方意图和理由」）：见 audience 'AI' 的投影（aiStructuredSummary）。 */
  const REPORT_VISIBILITY = Object.freeze({
    engagementTerms: 'PUBLIC',
    enemyReasoning: 'HIDDEN_UNTIL_END',
  });
  /* 给 AI 的出招理由范围（11-18 用户拍板：'ALL' 全部给）| 'KEY_PER_ROUND' 每回合挑一手关键的（意图有变化的优先，其次主导分项差最大的）|
     'LAST_TWO_ROUNDS' 最后两回合、至多 6 条（原先的写法）。 */
  const REPORT_AI_REASON_SCOPE = 'ALL';
  /* 自估胜算怎么展示（11-18 用户拍板：'TIER' 档位，AI 和玩家都用档位——稳占上风 / 占优 / 势均力敌 / 处于劣势 / 危急，开发视图保留精确数字）|
     'PERCENT' 精确百分比（原先的写法）。 */
  const REPORT_WIN_DISPLAY = 'TIER';
  // 测试用覆盖（覆盖测试与样例脚本切换上面两个开关；游戏里不设）：root.__LWCS_REPORT_OPTIONS__ = { aiReasonScope, winDisplay }。
  function reportOption(name, fallback) {
    const value = root.__LWCS_REPORT_OPTIONS__?.[name];
    return typeof value === 'string' && value ? value : fallback;
  }
  const internalSummonPattern = /(?:structured-summon|battle-summon|summon-instance|preview-summon):[^\s,，。；;|]+/gi;
  const internalSummonIdPattern = /^(?:structured-summon|battle-summon|summon-instance|preview-summon):/i;
  /*
   * 效果实例 ID（形如 `角色:skill:技能名:0:角色:skill:技能名:0:effect:0:1`）也是内部标识，
   * 但它不带上面那四种前缀，所以既躲过了 playerSafeText 的替换，也躲过了泄漏门禁——
   * 实测它会一路渲染到玩家界面上（见召唤类技能的 SUMMON_WINDOW 对账目标）。
   * 这类 ID 的稳定特征是含 `:skill:` 段，用它识别并统一替换成可读称谓。
   */
  const internalEffectInstancePattern = /[^\s:，。；;|]+:skill:[^\s，。；;|]+/gi;
  const passiveEventKinds = new Set([
    'state_tick',
    'round_recover',
    'state_expire',
    'state_remove',
    'summon_end',
    'lost_opportunity',
    'action_cancelled',
    'blocked_action',
  ]);
  const responseEventKinds = new Set([
    'reaction_window',
    'dodge',
    'defend',
    'guard',
    'counter_window',
    'counter',
    'reflect_damage',
  ]);
  const resultLabels = Object.freeze({
    DECLARED: '已声明',
    PENDING: '蓄力中',
    SUCCESS: '成功',
    FAILURE: '失败',
    FAILED: '失败',
    ABORTED: '已中止',
    BLOCKED: '已阻断',
    LOST: '未执行',
    COMPLETED: '已完成',
    NO_EFFECT: '未产生效果',
    RESISTED: '被抵抗',
    IMMUNE: '免疫',
    APPLIED: '已生效',
    GAIN: '获得',
    LOSS: '失去',
    CANCELLED: '已取消',
    EXPIRED: '已到期',
    HIT: '命中',
    MISS: '未命中',
    DRAW: '平局',
    // 观察类事实（副作用资格窗口、维持来源结束）：兜底句里不外露英文结果码（T26 第 1 批）。
    OBSERVED: '已记录',
  });
  const problemLabels = Object.freeze({
    TERMINAL_OPPORTUNITY: '终结机会',
    SURVIVAL_CRISIS: '生存危机',
    IMMINENT_DENIAL: '即将到来的关键威胁',
    ALLY_CRISIS: '队友危机',
    CAPABILITY_SHORTAGE: '有效行为不足',
    ADVANTAGE_WINDOW: '优势窗口',
    INFORMATION_DEFICIT: '情报不足',
    DISENGAGE_PRESSURE: '脱离压力',
    NEUTRAL_PROGRESS: '推进战果',
    STALEMATE: '打破僵局',
  });
  const classificationLabels = Object.freeze({
    HARD_INVALID: '机械不可行',
    DOMINATED: '被更优方案严格支配',
    TACTICAL_ERROR: '存在战术失误风险',
    CONTEXT_RISK: '具有情境风险',
    SELF_DEFEATING: '可能导致自毁',
    ZERO_PROGRESS: '无法推进局面',
    VIABLE: '可行',
  });
  const rejectionLabels = Object.freeze({
    HARD_INVALID: '机械条件不成立',
    DOMINATED: '同用途下收益更低且代价不低',
    ZERO_PROGRESS: '不会改变当前局面',
    ZERO_EFFECT_COSTLY: '没有有效边际且需要付出代价',
    CONTROL_WINDOW_NOT_REALIZABLE: '控制无法覆盖真实行动机会',
    UNCOMPENSATED_RESOURCE_BANKRUPTCY: '会造成无补偿的资源破产',
    UNCOMPENSATED_SELF_DEFEAT: '会造成无补偿的自毁',
    TERMINAL_OBJECTIVE_CONFLICT: '与当前战斗目标冲突',
    SUMMON_WINDOW_MISSING: '召唤物没有可兑现的行动窗口',
    // 决策层候选排除码（T26 第 1 批：原先查不到就退回内部码原文）。
    RULE_ENGAGEMENT_TERMS: '违反交手约定（不还手或只硬接）',
    RULE_MEDITATING: '冥想中不能应对',
    CAST_EXCEEDS_IMMEDIATE_BUDGET: '前摇太长，这次行动机会里放不出来',
    REACTION_BUDGET_EXCEEDED: '前摇太长，来不及用来应对',
  });
  const resourceLabels = Object.freeze({
    hp: '生命',
    HP: '生命',
    shield: '护盾',
    sp: '魂力',
    soul: '魂力',
    men: '精神力',
    spirit: '精神力',
    vit: '体力',
    sta: '体力',
    stamina: '体力',
  });
  const actionKindLabels = Object.freeze({
    BASIC_ATTACK: '普通攻击',
    DEFEND: '防御',
    EVADE: '闪避',
    COUNTER: '反击',
    OBSERVE: '观察',
    GUARD: '护卫',
    WITHDRAW: '撤退',
    RELEASE_SKILL: '魂技',
    USE_ITEM: '使用物品',
    EQUIP: '装备',
    PASS_OPPORTUNITY: '让过行动',
    FUSION_SKILL: '武魂融合技',
    // T26 第 1 批：佯装、罢手的动作码不外露。
    FEINT: '佯装蓄力',
    TRUCE: '提议罢手',
  });
  const previewStopReasonText = Object.freeze({
    BATTLE_TERMINAL: '已达到战斗终局。',
    SINGLE_ROUND_COMPLETE: '本次单回合结算已完成，战斗仍可继续。',
    ROUND_CAP_REACHED: '已达到本次预演回合上限，战斗仍可继续。',
    DAMAGE_THRESHOLD_REACHED: '本回合单目标伤害达到停推阈值，战斗仍可继续。',
    CONTINUE_CHANCE_REJECTED: '本回合续推概率未通过，战斗仍可继续。',
    WITHDRAWAL_SUCCEEDED: '撤离已经成功，本次推进结束。',
    ACTORS_UNABLE: '当前没有单位能够继续行动，本次推进结束。',
    RUNTIME_VALIDATION_FAILED: '战斗运行校验未通过。',
    PREVIEW_INTERRUPTED: '本次预演提前中断，战斗仍可继续。',
    // 中途罢手（BattleRuntime：对方提议、等战斗界面同意框）：本回合打完即停，战斗仍可继续。模板，{proposer} 是提议者（拍板 5）。
    TRUCE_PENDING: '{proposer}提议罢手，等待回应，战斗仍可继续。',
  });
  // 停止原因模板的参数（T26 第 3 批）：哪些码要哪些参数；参数是给人看的短名字，不许带模板符号。
  const previewStopReasonParams = Object.freeze({ TRUCE_PENDING: Object.freeze(['proposer']) });
  function renderStopReasonText(code = '', params = {}) {
    const template = previewStopReasonText[code];
    if (!template) return '';
    return template.replace(/\{(\w+)\}/g, (match, key) => text(params?.[key]) || match);
  }
  function validStopReasonParam(value = '') {
    const name = text(value);
    return !!name && name.length <= 40 && !/[{}<>\n]/.test(name);
  }

  function cloneValue(value) {
    return runtime.cloneValue(value);
  }

  function text(value = '') {
    return String(value ?? '').trim();
  }

  function compareUtf16(left = '', right = '') {
    const leftText = text(left);
    const rightText = text(right);
    return leftText < rightText ? -1 : leftText > rightText ? 1 : 0;
  }

  function stableVariant(key = '', variants = []) {
    let hash = 2166136261;
    for (const character of text(key)) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619) >>> 0;
    return variants[hash % variants.length];
  }

  function number(value, fallback = 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
  }

  function displayNumber(value) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return '0';
    if (Number.isInteger(numeric)) return String(numeric);
    const precision = Math.abs(numeric) >= 100 ? 1 : 2;
    return String(Number(numeric.toFixed(precision)));
  }

  function unique(values = []) {
    return [...new Set(values.map(value => text(value)).filter(Boolean))];
  }

  function uniqueBy(values = [], keyOf = value => value) {
    const seen = new Set();
    return values.filter(value => {
      const key = keyOf(value);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  function normalizeVisibilityMode(value = 'PLAYER') {
    const mode = text(value).toUpperCase();
    if (!visibilityModes.includes(mode)) throw new Error(`battle_report_visibility_mode_invalid:${mode || 'missing'}`);
    return mode;
  }

  function eventFactType(event = {}) {
    const kind = text(event?.eventKind);
    if (kind === 'state_tick') return 'STATE_TICK';
    if (kind === 'round_summary') return 'ROUND_SUMMARY';
    return text(event?.factType || runtime.inferFactType(kind, event) || 'EVENT');
  }

  function structuredResultCategory(event = {}) {
    if (text(event?.eventKind) !== 'hit_result') return '';
    const meta = event?.meta && typeof event.meta === 'object' ? event.meta : {};
    const primaryOutcome = text(event?.primaryOutcome || meta?.primaryOutcome).toLowerCase();
    const rawResult = text(event?.result || meta?.result).toLowerCase();
    if (['dodged', 'attack_missed', 'miss'].includes(primaryOutcome) || rawResult === 'miss') return 'MISS';
    if (Number(event?.appliedDamage ?? meta?.appliedDamage ?? event?.damage ?? meta?.damage ?? 0) > 0) return 'DAMAGE';
    if (Number(meta?.shieldAbsorb ?? 0) > 0 || primaryOutcome === 'shield_absorbed') return 'SHIELD';
    if (['hit', 'no_effect', 'full_hit', 'shield_absorbed'].includes(rawResult || primaryOutcome)) {
      return 'HIT_NO_DAMAGE';
    }
    return '';
  }

  function snapshotTeam(snapshot = {}, side = 'player') {
    const projected = side === 'player' ? snapshot?.team_player : snapshot?.team_enemy;
    if (Array.isArray(projected)) return projected;
    const formal = snapshot?.参战者?.[side === 'player' ? 'team_player' : 'team_enemy'];
    return Array.isArray(formal) ? formal : Object.values(formal || {});
  }

  function snapshotSummons(snapshot = {}) {
    if (Array.isArray(snapshot?.summons)) return snapshot.summons;
    return Object.values(snapshot?.召唤单位表 || {});
  }

  function snapshotUnits(snapshot = {}) {
    return [
      ...snapshotTeam(snapshot, 'player').map(unit => ({ unit, side: 'player' })),
      ...snapshotTeam(snapshot, 'enemy').map(unit => ({ unit, side: 'enemy' })),
      ...snapshotSummons(snapshot).map(unit => ({
        unit,
        side: text(unit?.side || unit?.阵营).toLowerCase().includes('enemy') ? 'enemy' : 'player',
      })),
    ];
  }

  function buildEntityDirectory(draft = {}, ledger = []) {
    const aliases = new Map();
    let summonSequence = 0;
    const register = (rawId, name, side = '', hostName = '') => {
      const id = text(rawId);
      if (!id) return null;
      const current = aliases.get(id);
      const internalSummon = internalSummonIdPattern.test(id);
      if (current) {
        if (!current.name && name) current.name = text(name);
        if (!current.side && side) current.side = text(side);
        if (!current.hostName && hostName) current.hostName = text(hostName);
        return current;
      }
      const entry = {
        rawId: id,
        publicId: internalSummon ? `summon-ref-${++summonSequence}` : id,
        name: text(name || id),
        side: text(side),
        hostName: text(hostName),
        internalSummon,
      };
      aliases.set(id, entry);
      if (entry.publicId && entry.publicId !== id) aliases.set(entry.publicId, entry);
      return entry;
    };
    [draft?.initialSnapshot, draft?.finalSnapshot].forEach(snapshot => {
      snapshotUnits(snapshot).forEach(({ unit, side }) => {
        const id = text(unit?.id || unit?.召唤键 || unit?.name || unit?.名称);
        const name = text(unit?.name || unit?.名称 || unit?.召唤名称 || id);
        const entry = register(id, name, side, unit?.宿主名);
        if (unit?.召唤键) register(unit.召唤键, name, side, unit?.宿主名);
        if (entry && name && !aliases.has(name)) aliases.set(name, entry);
      });
    });
    ledger.forEach(event => {
      const meta = event?.meta && typeof event.meta === 'object' ? event.meta : {};
      if (text(event?.eventKind) === 'summon_create') {
        const summonId = text(meta?.summonKey || event?.summonKey || event?.targetId);
        const summonName = text(meta?.summonName || event?.summonName || event?.createdName || event?.targetName || '召唤物');
        const entry = register(summonId, summonName, event?.targetSide, event?.actorName);
        if (entry && summonName && !aliases.has(summonName)) aliases.set(summonName, entry);
        // B1-P1(b)：预演口径别名（preview-summon:候选id:效果实例:序号）也注册到同一实体，
        // 使决策预演证据里的召唤 id 能在目录里解析出公开名。
        const previewSummonKey = text(meta?.previewSummonKey || event?.previewSummonKey);
        if (previewSummonKey) register(previewSummonKey, summonName, event?.targetSide, event?.actorName);
      }
      const actorId = text(event?.actorId);
      const actorName = text(event?.actorName);
      if (actorId) {
        const entry = register(actorId, actorName || actorId, event?.actorSide);
        if (entry && actorName && !aliases.has(actorName)) aliases.set(actorName, entry);
      }
      const targetId = text(event?.targetId);
      const targetName = text(event?.targetName);
      if (targetId) {
        const entry = register(targetId, targetName || targetId, event?.targetSide);
        if (entry && targetName && !aliases.has(targetName)) aliases.set(targetName, entry);
      }
    });
    const internalEntries = [...new Set(aliases.values())].filter(entry => entry?.internalSummon);
    const duplicateSummons = new Map();
    internalEntries.forEach(entry => {
      const baseName = text(entry?.name || '召唤物');
      if (!duplicateSummons.has(baseName)) duplicateSummons.set(baseName, []);
      duplicateSummons.get(baseName).push(entry);
    });
    duplicateSummons.forEach(entries => {
      if (entries.length <= 1) return;
      const usedNames = new Map();
      entries.forEach(entry => {
        const baseName = text(entry?.name || '召唤物');
        const ownedName = entry?.hostName ? `${entry.hostName}的${baseName}` : baseName;
        const sequence = (usedNames.get(ownedName) || 0) + 1;
        usedNames.set(ownedName, sequence);
        entry.name = sequence > 1 ? `${ownedName}（${sequence}）` : ownedName;
      });
    });
    return aliases;
  }

  function entityEntry(directory, value = '') {
    const key = text(value);
    return directory.get(key) || null;
  }

  function entityReferenceKeys(directory, value = '', fallback = '') {
    const keys = new Set([text(value), text(fallback)].filter(Boolean));
    [value, fallback].map(text).filter(Boolean).forEach(name => {
      const hostPrefix = name.match(/^(.+?)的.+/u)?.[1];
      if (hostPrefix) keys.add(hostPrefix);
    });
    const entry = entityEntry(directory, value) || entityEntry(directory, fallback);
    if (!entry) return keys;
    [
      entry.rawId,
      entry.publicId,
      entry.name,
      entry.hostName,
    ].map(text).filter(Boolean).forEach(key => keys.add(key));
    return keys;
  }

  function sameEntityReference(directory, leftId = '', leftName = '', rightId = '', rightName = '') {
    const leftKeys = entityReferenceKeys(directory, leftId, leftName);
    const rightKeys = entityReferenceKeys(directory, rightId, rightName);
    for (const key of leftKeys) {
      if (rightKeys.has(key)) return true;
    }
    return false;
  }

  function factReferenceMatchesTarget(
    directory,
    factId = '',
    factName = '',
    targetId = '',
    targetName = '',
    explicitFactHostName = '',
  ) {
    if (directEntityReferenceMatch(factId, factName, targetId, targetName)) return true;
    const factEntry = entityEntry(directory, factId) || entityEntry(directory, factName);
    const targetKeys = new Set([text(targetId), text(targetName)].filter(Boolean));
    const factHostName = text(explicitFactHostName) ||
      text(factEntry?.hostName) ||
      text(factName).match(/^(.+?)的.+/u)?.[1] ||
      '';
    return !!factHostName && targetKeys.has(factHostName);
  }

  function directEntityReferenceMatch(factId = '', factName = '', targetId = '', targetName = '') {
    const factKeys = new Set([text(factId), text(factName)].filter(Boolean));
    const targetKeys = new Set([text(targetId), text(targetName)].filter(Boolean));
    for (const key of factKeys) {
      if (targetKeys.has(key)) return true;
    }
    return false;
  }

  function factDirectlyBelongsToTarget(fact = {}, target = {}) {
    const targetIds = unique(fact?.targetIds || []);
    if (targetIds.length > 1) return false;
    return directEntityReferenceMatch(
      targetIds[0] || fact?.targetId,
      fact?.targetName,
      target?.targetId,
      target?.targetName,
    );
  }

  function factBelongsToTarget(directory, fact = {}, target = {}) {
    const targetId = text(target?.targetId);
    const targetName = text(target?.targetName);
    const factTargetIds = unique(fact?.targetIds || []);
    const factTargetNames = unique([
      fact?.targetName,
      fact?.targetId,
    ]);
    const factHostNames = Array.isArray(fact?.targetHostNames)
      ? fact.targetHostNames.map(text).filter(Boolean)
      : [];
    if (factTargetIds.length > 1) return false;
    if (factTargetIds.length === 1) {
      return factReferenceMatchesTarget(
        directory,
        factTargetIds[0],
        fact?.targetName,
        targetId,
        targetName,
        factHostNames[0] || '',
      );
    }
    return factTargetNames.some(targetValue =>
      factReferenceMatchesTarget(directory, targetValue, fact?.targetName, targetId, targetName)
    );
  }

  function factActorBelongsToTarget(directory, fact = {}, target = {}) {
    return factReferenceMatchesTarget(
      directory,
      fact?.actorId,
      fact?.actorName,
      target?.targetId,
      target?.targetName,
      fact?.actorHostName,
    );
  }

  function publicEntityId(directory, value = '') {
    const key = text(value);
    const entry = entityEntry(directory, key);
    if (entry?.publicId) return entry.publicId;
    return internalSummonIdPattern.test(key) ? 'summon-ref-unknown' : key;
  }

  function publicEntityName(directory, value = '', fallback = '') {
    const key = text(value);
    const entry = entityEntry(directory, key);
    if (entry?.name) return entry.name;
    return internalSummonIdPattern.test(key) ? '召唤物' : text(fallback || key);
  }

  function buildActionReferenceMap(ledger = []) {
    const references = new Map();
    ledger.forEach(event => {
      if (!['action_start', 'charge_start'].includes(text(event?.eventKind))) return;
      const actionId = text(event?.actionId);
      const eventId = text(event?.eventId);
      if (actionId && eventId) references.set(actionId, eventId);
    });
    return references;
  }

  function publicActionReference(actionId = '', actionReferences = new Map(), visibilityMode = 'PLAYER') {
    const rawId = text(actionId);
    if (!rawId) return '';
    if (visibilityMode === 'DEVELOPER') return rawId;
    return text(actionReferences.get(rawId));
  }

  function playerSafeText(value = '', directory = new Map()) {
    let result = text(value);
    if (!result) return '';
    const entries = [...new Set([...directory.values()])].filter(entry => entry?.internalSummon);
    entries.forEach(entry => {
      result = result.split(entry.rawId).join(entry.name || '召唤物');
    });
    return result
      .replace(internalSummonPattern, '召唤物')
      .replace(internalEffectInstancePattern, '召唤物')
      // 系统状态键（冥想、开武魂等的 __auto__: 前缀）不给玩家看（T26 第 2 批：「受【__auto__:冥想】影响」）。
      .replace(/__auto__:/g, '');
  }

  /* 对账诊断（matchDiagnostic）的 expectedTargetId/expectedEffectInstanceId 等字段
     携带内部效果实例/召唤 id，原样投影会触发 REPORT_VISIBILITY_LEAK（B7 生成
     duel_agile_counter_options 首次咬中，既有缺陷）。深度过 playerSafeText，
     与 :1687 targetName 的既有做法同口径。归报告线复核。 */
  function sanitizeDiagnosticForProjection(value, directory = new Map()) {
    if (typeof value === 'string') return playerSafeText(value, directory);
    if (Array.isArray(value)) return value.map(item => sanitizeDiagnosticForProjection(item, directory));
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [
        key, sanitizeDiagnosticForProjection(item, directory),
      ]));
    }
    return value;
  }

  function resourceName(event = {}) {
    const meta = event?.meta && typeof event.meta === 'object' ? event.meta : {};
    const raw = text(event?.resource || meta?.resource || meta?.resourceKey);
    return resourceLabels[raw] || raw || '资源';
  }

  const resourceOperationLabels = Object.freeze({
    PAY: '消耗',
    SUSTAIN_COST: '持续消耗',
    RESTORE: '恢复',
    REFUND: '返还',
    NATURAL_RECOVERY: '自然恢复',
    REDUCE: '削减',
    LOCK: '锁定',
    UNLOCK: '解锁',
  });

  function resourceTokenLabelFromParts(unit, operation) {
    const normalizedUnit = resourceLabels[text(unit)] || text(unit) || '资源';
    const normalizedOperation = text(operation).toUpperCase();
    return `${normalizedUnit}${resourceOperationLabels[normalizedOperation] || '变化'}`;
  }

  function resourceTokenLabel(event = {}) {
    const operation = text(event?.operation || event?.meta?.operation).toUpperCase();
    return resourceTokenLabelFromParts(resourceName(event), operation);
  }

  function resourceChangeSummary(event = {}) {
    const meta = event?.meta && typeof event.meta === 'object' ? event.meta : {};
    const kind = text(event?.eventKind).toLowerCase();
    const operation = text(event?.operation || meta?.operation || (kind === 'round_recover' ? 'NATURAL_RECOVERY' : '')).toUpperCase();
    const amount = Math.abs(number(meta?.amount ?? event?.amount ?? meta?.delta ?? event?.delta, 0));
    if (!amount) return '';
    const shownAmount = displayNumber(amount);
    const resource = resourceName(event);
    const actor = text(event?.actorName || event?.actorId);
    const target = text(event?.targetName || event?.targetId) || actor;
    if (operation === 'PAY') return `${actor}消耗${shownAmount}点${resource}`;
    if (operation === 'SUSTAIN_COST') return `${actor}持续消耗${shownAmount}点${resource}`;
    if (operation === 'REDUCE') return `${target}的${resource}减少${shownAmount}点`;
    if (operation === 'RESTORE') return `${target}恢复${shownAmount}点${resource}`;
    if (operation === 'REFUND') return `${target}返还${shownAmount}点${resource}`;
    if (operation === 'NATURAL_RECOVERY') return `${target}自然恢复${shownAmount}点${resource}`;
    if (operation === 'LOCK') return `${target}的${resource}锁定${shownAmount}点`;
    if (operation === 'UNLOCK') return `${target}的${resource}解锁${shownAmount}点`;
    return `${target}的${resource}发生变化${shownAmount}点`;
  }

  function resultLabel(event = {}) {
    const raw = text(event?.resultState || event?.result).toUpperCase();
    return resultLabels[raw] || text(event?.resultState || event?.result || '已记录');
  }

  function eventNumberToken(event, label, value, unit, sourceType, operation, visibilityMode, extra = {}) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return null;
    const deriveStatePair = extra?.deriveStatePair === true;
    const displayName = text(label);
    const displayUnit = text(unit);
    const meta = event?.meta && typeof event.meta === 'object' ? event.meta : {};
    const readFinite = (...values) => {
      const candidate = values.find(item => item !== undefined && item !== null && item !== '');
      return Number.isFinite(Number(candidate)) ? Number(candidate) : null;
    };
    const before = readFinite(
      event?.before,
      meta?.before,
      event?.previousValue,
      meta?.previousValue,
      event?.beforeValue,
      meta?.beforeValue,
    );
    const after = readFinite(
      event?.after,
      meta?.after,
      event?.currentValue,
      meta?.currentValue,
      event?.afterValue,
      meta?.afterValue,
    );
    const hasStatePair = deriveStatePair && before !== null && after !== null && before !== after;
    const isDecreaseFact = /伤害|损耗|吸收|消耗/.test(displayName) ||
      (text(sourceType) === 'SETTLEMENT' && displayUnit === 'HP');
    const derivedOperands = hasStatePair
      ? isDecreaseFact
        ? [
            { name: `${text(event?.targetName || '目标')}行动前${displayUnit || displayName}`, value: before, unit: displayUnit },
            { name: `${text(event?.targetName || '目标')}行动后${displayUnit || displayName}`, value: after, unit: displayUnit },
          ]
        : [
            { name: `${text(event?.targetName || '对象')}行动后${displayUnit || displayName}`, value: after, unit: displayUnit },
            { name: `${text(event?.targetName || '对象')}行动前${displayUnit || displayName}`, value: before, unit: displayUnit },
          ]
      : [{ name: '来源事实记录值', value: numeric, unit: displayUnit }];
    const derivedOperation = hasStatePair && text(sourceType) !== 'RESOURCE'
      ? 'SUBTRACT'
      : text(operation);
    const derivedRule = hasStatePair
      ? isDecreaseFact
        ? '行动前值 - 行动后值'
        : '行动后值 - 行动前值'
      : `按来源事实记录的${displayName}实际值`;
    return {
      tokenId: `${text(event?.eventId)}:number:${text(label)}:${text(unit)}`,
      displayName,
      label: displayName,
      value: numeric,
      unit: displayUnit,
      sourceName: text(event?.actionName || event?.finalActionName || event?.eventKind || '战斗结算'),
      sourceType: text(sourceType),
      operation: derivedOperation,
      sourceEventId: text(event?.eventId),
      sourceFactId: text(event?.eventId),
      visibility: visibilityMode,
      operands: Array.isArray(extra?.operands) ? extra.operands : derivedOperands,
      ...(hasStatePair && !Array.isArray(extra?.operands)
        ? { leftOperand: derivedOperands[0], rightOperand: derivedOperands[1] }
        : {}),
      derivationRule: text(extra?.derivationRule) || derivedRule,
      tacticalConsequence: `用于说明${displayName}对当前战斗的实际影响`,
      ...Object.fromEntries(Object.entries(extra).filter(([key]) => key !== 'deriveStatePair')),
    };
  }

  function numericTokens(event = {}, visibilityMode = 'PLAYER') {
    const meta = event?.meta && typeof event.meta === 'object' ? event.meta : {};
    const kind = text(event?.eventKind);
    const tokens = [];
    const push = token => {
      if (!token) return;
      if (tokens.some(item => item.label === token.label && item.unit === token.unit && item.value === token.value)) return;
      tokens.push({ ...token, tokenId: `${text(event?.eventId)}:number:${tokens.length + 1}` });
    };
    const appliedDamage = number(event?.appliedDamage ?? meta?.appliedDamage ?? event?.damage ?? meta?.damage, NaN);
    const delta = number(event?.delta ?? meta?.delta, NaN);
    if (kind === 'state_tick' && isHealingStateTick(event)) {
      const recovery = Math.max(0, number(delta, meta?.amount));
      if (recovery > 0) {
        push(eventNumberToken(event, '生命恢复', recovery, 'HP', 'SETTLEMENT', 'ADD', visibilityMode, {
          deriveStatePair: true,
        }));
      }
    } else if (Number.isFinite(appliedDamage) && appliedDamage > 0 && ['hit_result', 'state_tick', 'reflect_damage', 'self_damage'].includes(kind)) {
      push(eventNumberToken(event, '最终伤害', appliedDamage, 'HP', 'SETTLEMENT', 'SET', visibilityMode, {
        deriveStatePair: true,
      }));
    }
    if (Number.isFinite(delta) && delta !== 0 && kind === 'resource_change') {
      const operation = text(event?.operation || meta?.operation).toUpperCase();
      push(eventNumberToken(event, resourceTokenLabel(event), delta, resourceName(event), 'RESOURCE', operation, visibilityMode));
    }
    if (Number.isFinite(delta) && delta !== 0 && kind === 'item_consume') {
      push(eventNumberToken(event, '物品数量变化', delta, '件', 'ITEM', 'ITEM_CONSUME', visibilityMode));
    }
    const shieldAmount = number(meta?.amount ?? event?.amount, NaN);
    if (kind === 'shield_create' && Number.isFinite(shieldAmount) && shieldAmount > 0) {
      push(eventNumberToken(event, '护盾增加', shieldAmount, '护盾', 'SHIELD', 'ADD', visibilityMode));
    }
    if (kind === 'shield_break' && Number.isFinite(shieldAmount) && shieldAmount > 0) {
      push(eventNumberToken(event, '护盾损耗', shieldAmount, '护盾', 'SHIELD', 'SUBTRACT', visibilityMode, {
        deriveStatePair: true,
      }));
      const remainingShield = number(meta?.remainingShield, NaN);
      if (Number.isFinite(remainingShield) && remainingShield >= 0) {
        push(eventNumberToken(event, '剩余护盾', remainingShield, '护盾', 'SHIELD', 'SET', visibilityMode));
      }
    }
    const shieldAbsorb = number(meta?.shieldAbsorb, NaN);
    if (Number.isFinite(shieldAbsorb) && shieldAbsorb > 0) {
      push(eventNumberToken(event, '护盾吸收', shieldAbsorb, '护盾', 'SHIELD', 'SUBTRACT', visibilityMode, {
        deriveStatePair: true,
      }));
    }
    const damageMultiplier = number(meta?.damageMultiplier, NaN);
    if (Number.isFinite(damageMultiplier) && damageMultiplier >= 0 && damageMultiplier <= 1 && ['defend', 'guard'].includes(kind)) {
      push(eventNumberToken(event, '承伤比例', damageMultiplier * 100, '%', 'REACTION', 'MULTIPLY', visibilityMode));
    }
    const probability = number(
      event?.probability ??
      meta?.probability ??
      meta?.hitProbability ??
      meta?.dodgeRate ??
      meta?.successRate ??
      (visibilityMode === 'DEVELOPER' ? meta?.successProbability : undefined),
      NaN,
    );
    if (Number.isFinite(probability) && probability >= 0 && probability <= 1) {
      push(eventNumberToken(event, '成功率', probability * 100, '%', 'PROBABILITY', 'SET', visibilityMode));
    }
    const roll = number(event?.roll ?? meta?.roll ?? meta?.dodgeRoll ?? undefined, NaN);
    if (Number.isFinite(roll) && roll >= 0 && roll <= 1) {
      push(eventNumberToken(event, '随机值', roll * 100, '%', 'RANDOM', 'SET', visibilityMode));
    }
    const duration = number(event?.duration ?? meta?.duration, NaN);
    const controlWindow = text(event?.actionType) === 'control_opportunity' ? runtime.describeControlWindowChange(event) : null;
    const grantUse = event?.ruleCode === 'MECHANISM_GRANT_USE_CONSUMED' ? runtime.describeGrantedStateUse(event) : null;
    const grantExpiry = event?.ruleCode === 'MECHANISM_GRANT_EXPIRED' ? runtime.describeGrantedStateExpiry(event) : null;
    const movement = event?.ruleCode === 'PERSISTENT_STATE_TRANSFER' || meta.source === 'persistent_state_transfer'
      ? runtime.describeStateMovement(event) : null;
    if (movement) {
      if (movement.count !== null) push(eventNumberToken(event, '实际转移状态数', movement.count, '个', 'STATE', 'SET', visibilityMode));
    } else if (grantUse) {
      if (grantUse.remaining !== null) push(eventNumberToken(event, '剩余授予次数', grantUse.remaining, '次', 'STATE', 'SET', visibilityMode));
    } else if (grantExpiry) {
      if (grantExpiry.remaining !== null) push(eventNumberToken(event, '到期失效次数', grantExpiry.remaining, '次', 'STATE', 'SET', visibilityMode));
    } else if (controlWindow) {
      if (controlWindow.remaining !== null) push(eventNumberToken(event, '剩余控制行动窗口', controlWindow.remaining, '个有效窗口', 'WINDOW', 'SET', visibilityMode));
    } else if (Number.isFinite(duration) && duration > 0 && /state|summon|shield|effect/.test(kind) &&
      !['state_remove', 'state_expire'].includes(kind) &&
      (!['state_apply', 'state_replace'].includes(kind) || !rejectedStateApplication(event))) {
      push(eventNumberToken(event, '持续时间', duration, '回合', 'WINDOW', 'SET', visibilityMode));
    }
    if (['state_apply', 'state_replace'].includes(kind) && !rejectedStateApplication(event)) {
      const evidence = meta?.evidence && typeof meta.evidence === 'object' ? meta.evidence : {};
      const after = meta?.after && typeof meta.after === 'object' ? meta.after : {};
      const adjustment = text(evidence?.value || after?.数值);
      const match = adjustment.match(/^([+-]?\d+(?:\.\d+)?)\s*%$/);
      if (match) {
        push(eventNumberToken(event, '状态效果调整', Number(match[1]), '%', 'STATE', 'ADD', visibilityMode));
      }
    }
    const quantity = number(event?.quantity ?? event?.count ?? meta?.quantity ?? meta?.count, NaN);
    if (Number.isFinite(quantity) && quantity > 0 && /item|creation|summon/.test(kind)) {
      push(eventNumberToken(event, '数量', quantity, '个', 'QUANTITY', 'SET', visibilityMode));
    }
    if (kind === 'create' && Number.isFinite(quantity) && quantity > 0) {
      push(eventNumberToken(event, '制作数量', quantity, '份', 'INVENTORY', 'ADD', visibilityMode));
    }
    if (kind === 'effect_resolved' && text(event?.effectPrototype) === '属性修正') {
      const evidence = meta?.evidence && typeof meta.evidence === 'object' ? meta.evidence : {};
      const attribute = text(meta?.effectDetail?.attribute || evidence?.attribute || '属性');
      const current = number(evidence?.current, NaN);
      const next = number(evidence?.next, NaN);
      const statDelta = number(evidence?.delta, NaN);
      if (Number.isFinite(current)) push(eventNumberToken(event, `${attribute}原值`, current, '', 'ATTRIBUTE', 'READ', visibilityMode));
      if (Number.isFinite(statDelta)) push(eventNumberToken(event, `${attribute}变化`, statDelta, '', 'ATTRIBUTE', 'ADD', visibilityMode));
      if (Number.isFinite(next)) push(eventNumberToken(event, `${attribute}结果`, next, '', 'ATTRIBUTE', 'SET', visibilityMode));
    }
    if (visibilityMode === 'DEVELOPER' && kind === 'action_cost') {
      const cost = number(meta?.amount, NaN);
      if (Number.isFinite(cost) && cost > 0) {
        push(eventNumberToken(event, '审计成本', cost, resourceName(event), 'COST_AUDIT', 'SET', visibilityMode));
      }
    }
    pushMechanicTokens(event, push, visibilityMode);
    return tokens;
  }

  function isHealingStateTick(event = {}) {
    if (text(event?.eventKind) !== 'state_tick') return false;
    const meta = event?.meta && typeof event.meta === 'object' ? event.meta : {};
    return number(event?.delta ?? meta?.delta, 0) > 0 ||
      /恢复|HEAL|HOT|RECOVER/i.test(text(event?.result || event?.operation || meta?.operation));
  }

  function stateName(event = {}) {
    const meta = event?.meta && typeof event.meta === 'object' ? event.meta : {};
    return text(
      event?.stateName ||
      meta?.stateName ||
      meta?.state ||
      meta?.evidence?.state ||
      meta?.effectDetail?.state ||
      meta?.effectDetail?.attribute ||
      meta?.effectDetail?.check ||
      meta?.effectDetail?.settlement,
    );
  }

  function stateApplicationText(event, label) {
    const meta = event?.meta || {};
    const type = text(meta.after?.类型 || meta.stateType || event?.stateType || meta.evidence?.stateType).toLowerCase();
    return type === 'buff' ? `获得【${label}】` : type === 'debuff' ? `陷入【${label}】` : `进入【${label}】状态`;
  }

  function deathSaveText(event) {
    if (event?.ruleCode !== 'RULE_DEATH_SAVE_CONSUMED') return '';
    const remaining = event.meta?.deathSaveRemainingCount;
    return `消耗1次免死${event.meta?.after === 1 ? '，保留1点生命' : ''}${typeof remaining === 'number' && Number.isFinite(remaining) && remaining >= 0 ? `，剩余${remaining}次` : ''}`;
  }

  function percentText(value) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return '';
    const percent = Math.abs(numeric) <= 1.000001 ? numeric * 100 : numeric;
    return `${displayNumber(percent)}%`;
  }

  // 文本里的小数按报告的数字格式（displayNumber：百位以上一位小数，其余两位）写给玩家与 AI，例如库角色解析后的技能数值
  // 「+36.8939%」、维持费用「4958.628点」；原值留在事实与账本里。
  function formatTextNumbers(value = '') {
    return String(value).replace(/\d+\.\d+/g, number => displayNumber(number));
  }

  function signedValueText(value) {
    const raw = text(value);
    if (raw) return formatTextNumbers(raw);
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return '';
    return numeric > 0 ? `+${displayNumber(numeric)}` : displayNumber(numeric);
  }

  function playerStateName(value = '', directory = new Map()) {
    const raw = playerSafeText(value, directory);
    const labels = {
      '命中判定修正': '命中能力调整',
      '反应判定修正': '反应能力调整',
      '受到伤害结算修正': '承伤效果调整',
      '防御剥夺结算修正': '防御效果调整',
      '技能效果(冰)结算修正': '冰系技能效果调整',
      '位移执行': '位置调整',
    };
    return labels[raw] || raw;
  }

  function persistentRemovalStateNames(event = {}, directory = new Map()) {
    if (text(event?.eventKind) !== 'state_remove' || text(event?.ruleCode) !== 'PERSISTENT_STATE_REMOVAL') return null;
    const names = Array.isArray(event?.meta?.removedStateNames) ? event.meta.removedStateNames : [];
    return unique(names.map(name => playerStateName(name, directory)).filter(Boolean));
  }

  function playerActionStateName(value = '', directory = new Map()) {
    const raw = playerSafeText(value, directory);
    const labels = {
      ACTIVE: '战斗',
      READY: '战斗',
      STAMINA_EXHAUSTED: '失去战斗力（体力耗尽）',
      UNCONSCIOUS: '昏迷',
      INCAPACITATED: '失去战斗力',
      DEAD: '死亡',
      SUBDUED: '被制服',
      SURRENDERED: '认输',
      WITHDRAWN: '已撤离',
      ABYSS_REPELLED: '退回深渊（未被杀死）',
      RING_OUT: '出界判负',
      CONTROLLED: '受控制',
      UNAVAILABLE: '暂时无法行动',
    };
    return labels[raw.toUpperCase()] || raw;
  }

  function playerStateDescription(event = {}, directory = new Map()) {
    const meta = event?.meta && typeof event.meta === 'object' ? event.meta : {};
    const evidence = meta?.evidence && typeof meta.evidence === 'object' ? meta.evidence : {};
    const after = meta?.after && typeof meta.after === 'object' ? meta.after : {};
    const combatEffect = evidence?.combatEffect && typeof evidence.combatEffect === 'object'
      ? evidence.combatEffect
      : after?.战斗效果 && typeof after.战斗效果 === 'object'
        ? after.战斗效果
        : {};
    const rate = (value, label, direction) => {
      const numeric = Number(value || 0);
      return numeric > 0 ? `${label}${direction}${percentText(numeric)}` : '';
    };
    const descriptions = [
      rate(combatEffect.hit_bonus, '命中率', '提高'),
      rate(combatEffect.hit_penalty, '命中率', '降低'),
      rate(combatEffect.dodge_bonus, '闪避率', '提高'),
      rate(combatEffect.dodge_penalty, '闪避率', '降低'),
      rate(combatEffect.reaction_bonus, '即时反应成功率', '提高'),
      rate(combatEffect.reaction_penalty, '即时反应成功率', '降低'),
      rate(combatEffect.damage_bonus, '造成伤害', '提高'),
      rate(combatEffect.damage_reduction, '承受伤害', '降低'),
      rate(combatEffect.armor_pen, '防御效果', '削弱'),
    ].filter(Boolean);
    if (Number(combatEffect.skill_effect_mult || 0) > 1 + 1e-9) {
      const element = text(evidence?.element || after?.限定元素);
      descriptions.push(`${element ? `${element}系` : ''}技能效果提高${percentText(Number(combatEffect.skill_effect_mult) - 1)}`);
    }
    const positionType = text(evidence?.positionType || combatEffect?.position_type);
    if (positionType) {
      const projection = text(evidence?.projection || combatEffect?.position_projection);
      descriptions.push(`${positionType}位置${projection ? `，影响后续${projection}` : ''}`);
    }
    const attribute = playerSafeText(evidence?.attribute || after?.属性 || after?.属性名称, directory);
    const value = signedValueText(evidence?.value || after?.数值);
    if (attribute && value) descriptions.push(`${attribute}${value.startsWith('-') ? '降低' : '提高'}${value.replace(/^[+-]/, '')}`);
    const label = playerStateName(stateName(event), directory);
    return descriptions.length ? `${label}：${unique(descriptions).join('，')}` : label;
  }

  function isTerminalCancellation(event = {}) {
    const meta = event?.meta && typeof event.meta === 'object' ? event.meta : {};
    return text(event?.ruleCode || meta?.reasonCode || meta?.reason).toUpperCase() === 'BATTLE_TERMINAL';
  }

  function describeEffectResolved(event = {}, actor = '行动者', target = '目标', action = '行动', directory = new Map()) {
    if (text(event?.eventKind) !== 'effect_resolved') return '';
    if (text(event?.result).toLowerCase() === 'no_effect' || text(event?.resultState).toUpperCase() === 'NO_EFFECT') return '';
    const meta = event?.meta && typeof event.meta === 'object' ? event.meta : {};
    if (meta?.wrapperOnly === true) return '';
    const evidence = meta?.evidence && typeof meta.evidence === 'object' ? meta.evidence : {};
    const detail = meta?.effectDetail && typeof meta.effectDetail === 'object' ? meta.effectDetail : {};
    if (evidence?.marginal === false) return '';

    const safeTarget = target || actor;
    const state = playerSafeText(evidence?.state || evidence?.stateName || detail?.state, directory);
    const duration = Math.max(0, number(evidence?.duration ?? detail?.duration ?? event?.duration, 0));
    const durationText = duration > 0 ? `，持续${duration}回合` : '';
    const current = number(evidence?.current, NaN);
    const next = number(evidence?.next, NaN);
    const delta = number(evidence?.delta, NaN);
    const attribute = playerSafeText(evidence?.attribute || detail?.attribute, directory);
    if (attribute && Number.isFinite(current) && Number.isFinite(next) && Math.abs(next - current) > 0.0001) {
      return `使${safeTarget}的${attribute}由${displayNumber(current)}变为${displayNumber(next)}`;
    }
    if (attribute && Number.isFinite(delta) && Math.abs(delta) > 0.0001) {
      return `使${safeTarget}的${attribute}${delta > 0 ? '提升' : '降低'}${displayNumber(Math.abs(delta))}`;
    }
    if (attribute && evidence?.refreshed === true) {
      const duration = Math.max(0, number(evidence?.duration ?? detail?.duration ?? event?.duration, 0));
      return `刷新${safeTarget}的${attribute}修正${duration > 0 ? `，持续${duration}回合` : ''}`;
    }
    if (attribute && Array.isArray(evidence?.changes) && evidence.changes.length) {
      const changed = evidence.changes
        .map(change => {
          const changeAttribute = playerSafeText(change?.attribute, directory);
          const changeCurrent = number(change?.current, NaN);
          const changeNext = number(change?.next, NaN);
          if (!changeAttribute || !Number.isFinite(changeCurrent) || !Number.isFinite(changeNext)) return '';
          return `${changeAttribute}由${displayNumber(changeCurrent)}变为${displayNumber(changeNext)}`;
        })
        .filter(Boolean);
      if (changed.length) return `预计使${safeTarget}的${changed.join('、')}`;
    }

    const combatEffect = evidence?.combatEffect && typeof evidence.combatEffect === 'object'
      ? evidence.combatEffect
      : {};
      const positionType = playerSafeText(evidence?.positionType || combatEffect?.position_type, directory);
      const positionObject = playerSafeText(evidence?.positionObject || combatEffect?.position_object, directory);
      if (positionType || positionObject || Number.isFinite(number(evidence?.distance ?? combatEffect?.position_distance, NaN))) {
        const subject = positionObject === '自身' ? '自身' : positionObject === '目标' ? safeTarget : positionObject || safeTarget;
        return `记录${subject}${positionType ? positionType : '位移'}${durationText}`;
    }
    if (combatEffect?.resource_lock === true) {
      const lockedResource = playerSafeText(combatEffect?.locked_resource || '资源', directory);
      const lockedRatio = percentText(combatEffect?.locked_ratio);
      return `锁定${safeTarget}的${lockedResource}${lockedRatio ? `（${lockedRatio}）` : ''}${durationText}`;
    }
    const combatParts = [];
    const appendRate = (positiveKey, negativeKey, label) => {
      const positive = Number(combatEffect?.[positiveKey] || 0);
      const negative = Number(combatEffect?.[negativeKey] || 0);
      if (positive > 0) combatParts.push(`${label}提高${percentText(positive)}`);
      if (negative > 0) combatParts.push(`${label}降低${percentText(negative)}`);
    };
    appendRate('hit_bonus', 'hit_penalty', '命中率');
    appendRate('dodge_bonus', 'dodge_penalty', '闪避率');
    appendRate('reaction_bonus', 'reaction_penalty', '即时反应成功率');
    appendRate('damage_bonus', '', '造成的伤害');
    appendRate('', 'damage_reduction', '受到的伤害');
    appendRate('armor_pen', '', '防御剥夺');
    if (Number(combatEffect?.lock_level || 0) > 0) combatParts.push(`目标锁定强度${percentText(combatEffect.lock_level)}`);
    if (Number(combatEffect?.cast_speed_penalty || 0) > 0) combatParts.push(`蓄力速度降低${percentText(combatEffect.cast_speed_penalty)}`);
    if (Number(combatEffect?.dot_damage_ratio || 0) > 0) combatParts.push(`持续伤害提高${percentText(combatEffect.dot_damage_ratio)}`);
    if (combatEffect?.skip_turn === true || combatEffect?.cannot_act === true) combatParts.push('取消下一次行动机会');
    if (combatEffect?.cannot_react === true) combatParts.push('无法进行即时反应');
    if (combatEffect?.silence === true) combatParts.push('无法释放受限技能');
    if (combatEffect?.disarm === true) combatParts.push('无法进行武器攻击');
    if (combatEffect?.blind === true) combatParts.push('进入致盲状态');
    if (combatParts.length) return `使${safeTarget}${combatParts.join('，')}${durationText}`;

    const settlement = playerSafeText(detail?.settlement, directory);
    const check = playerSafeText(detail?.check, directory);
    const value = signedValueText(detail?.value);
    if (settlement || check) {
      const subject = settlement || check;
      if (value) {
        const verb = /^[-−]/.test(value) ? '降低' : '提高';
        const normalizedValue = value.replace(/^[-−+]/, '');
        const label = settlement === '受到伤害'
          ? `${safeTarget}后续受到伤害`
          : settlement === '造成伤害'
            ? `${actor}对${safeTarget}造成的伤害`
            : `${safeTarget}的${subject}`;
        return `使${label}${verb}${normalizedValue}${durationText}`;
      }
      return `使${safeTarget}的${subject}规则已生效${durationText}`;
    }
    if (state) return `使${safeTarget}获得【${state}】${durationText}`;
    if (Array.isArray(evidence?.removedKeys) && evidence.removedKeys.length) {
      return `使${safeTarget}移除${evidence.removedKeys.length}项状态`;
    }
    if (evidence?.rewind === true) return `使${safeTarget}的战斗状态回溯至记录节点`;
    if (Number.isFinite(Number(evidence?.adjustment)) && Number(evidence.adjustment) !== 0) {
      const adjustment = Number(evidence.adjustment);
      return `使${safeTarget}的持续窗口${adjustment > 0 ? '延长' : '缩短'}${Math.abs(adjustment)}回合`;
    }
    if (Number.isFinite(Number(evidence?.multiplier)) && Number(evidence.multiplier) > 0) {
      return `使${safeTarget}获得${displayNumber(evidence.multiplier)}倍后续强化${durationText}`;
    }
    if (evidence?.rule) return `使${safeTarget}相关规则【${playerSafeText(evidence.rule, directory)}】已生效`;
    if (evidence?.trigger && Number(evidence?.count || 0) > 0) {
      return `使${safeTarget}获得${Math.max(1, Math.round(Number(evidence.count)))}项可在【${playerSafeText(evidence.trigger, directory)}】触发的机制`;
    }
    if (text(event?.primaryOutcome).toUpperCase() === 'BELIEF_CHANGED' && evidence?.interference) {
      return `使${safeTarget}的判断受到【${playerSafeText(evidence.interference, directory)}】干扰${durationText}`;
    }
    return '';
  }

  const sustainBreakReasonLabels = Object.freeze({
    SUSTAIN_COST_INVALID: '维持消耗无效',
    SUSTAIN_ENVIRONMENT_BLOCKED: '环境限制',
    SUSTAIN_ENVIRONMENT_CONTEXT_UNAVAILABLE: '环境规则不可用',
    SUSTAIN_RESOURCE_INSUFFICIENT: '资源不足',
  });

  function readSustainBreakReason(event = {}) {
    if (
      text(event?.eventKind) !== 'state_tick' ||
      text(event?.actionType) !== 'sustain_break' ||
      text(event?.resultState).toUpperCase() !== 'FAILURE'
    ) return '';
    const ruleCode = text(event?.ruleCode);
    return Object.hasOwn(sustainBreakReasonLabels, ruleCode) ? sustainBreakReasonLabels[ruleCode] : '';
  }

  function isMissingSustainEffectDiagnostic(event = {}) {
    return text(event?.eventKind) === 'state_tick' &&
      text(event?.actionType).toUpperCase() === 'RELEASE_SKILL' &&
      text(event?.ruleCode) === 'SUSTAIN_EFFECT_MISSING' &&
      text(event?.result) === 'diagnostic' &&
      text(event?.resultState).toUpperCase() === 'FAILURE';
  }

  function sustainBreakUnitStates(event = {}) {
    const data = event.meta?.sustainStateTerminations;
    if (!readSustainBreakReason(event) || event.meta?.sustainStateTerminationsInvalid === true ||
        !data || data.version !== 1 || data.scope !== 'EXACT_DELETED_STATE_OWNERS' ||
        data.payerId !== event.actorId || data.sustainSourceActionId !== event.sourceActionId ||
        !Array.isArray(data.rows) || data.rowCount !== data.rows.length || !data.rows.length ||
        !Array.from(data.rows).every(row => row && typeof row.targetId === 'string' && row.targetId && row.targetId === row.targetId.trim() &&
          typeof row.stateKey === 'string' && row.stateKey && typeof row.stateName === 'string' && row.stateName) ||
        !Array.isArray(data.unitStates) || !data.unitStates.length) return null;
    const targets = new Set(data.rows.map(row => row.targetId)), seen = new Set();
    if (!Array.from(data.unitStates).every(row => row && targets.has(row.targetId) && !seen.has(row.targetId) && seen.add(row.targetId) &&
        Array.isArray(row.stateNames) && Array.from(row.stateNames).every(name => typeof name === 'string' && name && name === name.trim()) &&
        new Set(row.stateNames).size === row.stateNames.length) || seen.size !== targets.size) return null;
    return data.unitStates;
  }

  function summarizeSustainBreakEvent(event = {}, directory = new Map()) {
    const reason = readSustainBreakReason(event);
    if (!reason) return '';
    const meta = event?.meta && typeof event.meta === 'object' ? event.meta : {};
    const actor = publicEntityName(directory, event?.actorId || event?.actorName, event?.actorName);
    const target = publicEntityName(directory, event?.targetId || event?.targetName, event?.targetName);
    const stateName = playerSafeText(
      meta?.stateName || event?.actionName || event?.finalActionName || '维持效果',
      directory,
    ) || '维持效果';
    const unitStates = sustainBreakUnitStates(event);
    if (unitStates) return `【${stateName}】维持中断（${reason}），${unitStates.map(row => publicEntityName(directory, row.targetId, row.targetId)).join('、')}的相关效果已解除`;
    return `${target || actor || '目标'}的【${stateName}】维持中断（${reason}），效果已解除`;
  }

  function summarizeSideEffectEvent(event = {}, directory = new Map()) {
    const kind = text(event?.eventKind);
    const meta = event?.meta && typeof event.meta === 'object' ? event.meta : {};
    const sideEffectType = playerSafeText(meta?.sideEffectType || '', directory);
    if (
      !['state_apply', 'state_replace', 'resource_change', 'effect_resolved'].includes(kind) ||
      text(event?.effectPrototype) !== '副作用' || !sideEffectType
    ) return '';
    const receiver = publicEntityName(directory, event?.targetId || event?.targetName, event?.targetName)
      || publicEntityName(directory, event?.actorId || event?.actorName, event?.actorName) || '目标';
    const code = text(event?.ruleCode);
    const outcome = code === 'SIDE_EFFECT_TRIGGERED' ? 'applied'
      : code === 'SIDE_EFFECT_BLOCKED' ? 'blocked' : code === 'SIDE_EFFECT_NOT_TRIGGERED' ? 'failed' : '';
    const passed = outcome === 'applied' || outcome === 'blocked';
    const numeric = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
    const probability = event?.probability, roll = event?.roll;
    // 缺抽签参数不抹掉定性回执；矛盾回执则与离线统计一样保持未知，不能降为失败或退回普通状态/资源成功文案。
    let unknown = !outcome || meta.sideEffectTrialNumericInvalid === true ||
      typeof meta.probabilityPassed === 'boolean' && meta.probabilityPassed !== passed ||
      [probability,roll,meta.probability,meta.roll].some(value => value != null && !numeric(value));
    for (const [top, nested] of [[probability,meta.probability],[roll,meta.roll]]) {
      if (nested != null && top !== nested) unknown = true;
    }
    const results = {applied:['TRIGGERED','APPLIED','SUCCESS'],blocked:['BLOCKED','IMMUNE','RESISTED'],failed:['FAILED','FAILURE','NOT_TRIGGERED']};
    const states = {applied:['SUCCESS','APPLIED'],blocked:['NO_EFFECT','BLOCKED','IMMUNE','RESISTED'],failed:['NO_EFFECT','FAILURE','FAILED']};
    const result = text(event?.result).toUpperCase(), state = text(event?.resultState).toUpperCase();
    if (outcome && (result && !results[outcome].includes(result) || state && !states[outcome].includes(state))) unknown = true;
    if (numeric(probability) && numeric(roll) && (probability >= 1 || probability > 0 && roll < probability) !== passed) unknown = true;
    if (unknown) return `${receiver}的【${sideEffectType}】副作用结果记录不完整或矛盾，无法确认是否生效`;
    if (
      !['state_apply', 'resource_change'].includes(kind) ||
      text(event?.ruleCode) !== 'SIDE_EFFECT_TRIGGERED' ||
      text(event?.result) !== 'triggered' ||
      text(event?.resultState).toUpperCase() !== 'SUCCESS'
    ) return '';
    const source = playerSafeText(event?.actionName || '', directory);
    const sourceText = source ? `（来源【${source}】）` : '';
    const prefix = `${receiver}触发【${sideEffectType}】副作用，`;
    if (kind === 'resource_change') {
      const delta = event?.delta ?? meta?.delta;
      const rawResource = text(event?.resource || meta?.resource || meta?.resourceKey);
      if (typeof delta !== 'number' || !Number.isFinite(delta) || delta === 0 || !rawResource) return '';
      const resource = playerSafeText(resourceName(event), directory);
      return `${prefix}${resource}${delta < 0 ? '减少' : '增加'}${Math.abs(delta)}点${sourceText}`;
    }
    const stateName = playerStateName(meta?.stateName || event?.stateName || '', directory);
    if (!stateName) return '';
    const duration = event?.duration ?? meta?.duration;
    const durationText = typeof duration === 'number' && Number.isFinite(duration) && duration > 0
      ? `，持续${duration}回合` : '';
    return `${prefix}${stateApplicationText(event, stateName)}${durationText}${sourceText}`;
  }

  function reportActorTargetLabels(record = {}, actorName = '', targetName = '') {
    const actor = String(actorName || '').trim();
    const target = String(targetName || '').trim();
    const original = { actor, target };
    if (!['action_start', 'hit_result'].includes(String(record?.eventKind || '').trim()) ||
        !actor || actor !== target) return original;
    const actorId = String(record?.actorId || '').trim();
    const targetIds = [...new Set([
      record?.targetId,
      ...(Array.isArray(record?.targetIds) ? record.targetIds : []),
    ].map(value => String(value || '').trim()).filter(Boolean))];
    const actorSide = String(record?.actorSide || '').trim();
    const targetSide = String(record?.targetSide || '').trim();
    if (!actorId || targetIds.length !== 1 || actorId === targetIds[0] ||
        !['player', 'enemy'].includes(actorSide) ||
        !['player', 'enemy'].includes(targetSide) || actorSide === targetSide) return original;
    return {
      actor: `${actor}（${actorSide === 'player' ? '我方' : '敌方'}）`,
      target: `${target}（${targetSide === 'player' ? '我方' : '敌方'}）`,
    };
  }

  /*
   * 机制事实（T26 第 2 批，战报骨架设计-20261118 第二节 A）
   *
   * 账本里的机制事件落成 fact.mechanic = { kind, phase, subjectIds, values, judgement, visibility }：
   *   ENGAGEMENT_TERMS 交手约定 / OBJECTIVE_PROGRESS 赌约进度（接满攻击次数）/ GUARD_BREAK 破防判定 / TRUCE 罢手回应 /
   *   MEDITATION 冥想（开始、被打断、额外恢复）/ ELEMENT_ACCUM 元素积蓄（失控、自爆、被打断）/ FEINT 佯装（摆出、迎击、收回）/ CLASH 对轰 / PREEMPT 抢先 / REFEREE 裁判出手。
   * judgement 的写法和出招记录的分项一致：check（判什么）、inputs（参与的量）、rule（怎么判）、ratio、outcome。
   * 对轰、抢先只给比值、门槛和结果，不给双方威力原值（拍板 11）。
   */
  function mechanicSideOf(directory = new Map(), id = '') {
    return text(entityEntry(directory, id)?.side);
  }

  function mechanicNames(directory = new Map(), values = []) {
    return (Array.isArray(values) ? values : []).map(value => publicEntityName(directory, value, value)).filter(Boolean);
  }

  // 交手约定可见性：PUBLIC 双方公示；OWN_SIDE 只公示我方单位的约定（见 REPORT_VISIBILITY）。
  function visibleEngagementTerms(terms = {}, directory = new Map()) {
    const ownOnly = REPORT_VISIBILITY.engagementTerms === 'OWN_SIDE';
    const keep = name => !ownOnly || mechanicSideOf(directory, name) === 'player';
    const listed = value => (Array.isArray(value) ? value : []).map(text).filter(Boolean).filter(keep);
    const caps = Object.fromEntries(Object.entries(terms?.压制修为 && typeof terms.压制修为 === 'object' ? terms.压制修为 : {})
      .map(([name, level]) => [text(name), Math.floor(number(level, 0))]).filter(([name, level]) => name && level > 0 && keep(name)));
    const ringTerm = terms?.限魂技;
    const ringCaps = ringTerm && typeof ringTerm === 'object'
      ? Object.fromEntries(Object.entries(ringTerm).map(([name, cap]) => [text(name), Math.floor(number(cap, 0))]).filter(([name, cap]) => name && cap > 0 && keep(name)))
      : {};
    const ringCapAll = ringTerm && typeof ringTerm === 'object' ? 0 : Math.max(0, Math.floor(number(ringTerm, 0)));
    return { 不还手: listed(terms?.不还手), 只硬接: listed(terms?.只硬接), 压制修为: caps, 限魂技: ringCaps, 全体限魂技: ringCapAll };
  }

  const clashResultTexts = Object.freeze({
    won: '压过了对方',
    even: '势均力敌，双方都被震到',
    lost: '被对方压过',
    late: '出手慢了一步，没赶上',
  });
  const preemptResultTexts = Object.freeze({
    held: '拦下了这一招',
    disrupted: '扰乱了这一招',
    failed: '没能拦下',
  });

  function isMeditationEvent(event = {}) {
    const name = text(event?.meta?.stateName || event?.actionName);
    return name === '冥想' || name === '__auto__:冥想';
  }

  // 判定演算里的数给人看：两位小数（与战报文字 displayNumber 同口径；缺值保持 NaN，调用处按 Number.isFinite 判断）。
  function roundJudgement(value) {
    const numeric = Number(value);
    return Number.isFinite(numeric) ? Number(numeric.toFixed(Math.abs(numeric) >= 100 ? 1 : 2)) : NaN;
  }

  function buildMechanic(event = {}, directory = new Map()) {
    const kind = text(event?.eventKind);
    const meta = event?.meta && typeof event.meta === 'object' ? event.meta : {};
    const result = text(event?.result).toLowerCase();
    const visibility = { player: 'FULL', ai: 'OUTCOME_ONLY' };
    const actorId = text(event?.actorId);
    const targetId = text(event?.targetId);
    if (kind === 'engagement_terms') {
      const terms = visibleEngagementTerms(meta?.terms || {}, directory);
      return {
        kind: 'ENGAGEMENT_TERMS', phase: 'declared',
        subjectIds: unique([...terms.不还手, ...terms.只硬接, ...Object.keys(terms.压制修为), ...Object.keys(terms.限魂技)]),
        values: terms, judgement: null,
        visibility: { player: REPORT_VISIBILITY.engagementTerms === 'PUBLIC' ? 'FULL' : 'OWN_ONLY', ai: REPORT_VISIBILITY.engagementTerms === 'PUBLIC' ? 'FULL' : 'OWN_ONLY' },
      };
    }
    if (kind === 'objective_progress') {
      const progress = meta?.progress || {};
      if (text(progress?.progressKind) === 'GUARD_BREAK') {
        const broken = progress?.broken === true;
        return {
          kind: 'GUARD_BREAK', phase: broken ? 'broken' : 'held', subjectIds: [actorId, targetId].filter(Boolean),
          values: { attacker: publicEntityName(directory, actorId, event?.actorName), target: publicEntityName(directory, targetId, event?.targetName), landed: progress?.landed === true },
          judgement: {
            check: '破防',
            inputs: {
              [text(progress?.attackStat) || '力量']: roundJudgement(number(progress?.attack, 0)),
              [text(progress?.defenseStat) || '防御']: roundJudgement(number(progress?.defense, 0)),
              在防御: progress?.defended === true,
              削防: roundJudgement(number(progress?.strip, 0)),
              穿透: roundJudgement(number(progress?.pen, 0)),
              门槛倍数: number(progress?.multiplier, 0),
            },
            rule: `${text(progress?.attackStat) || '力量'} ÷ (${text(progress?.defenseStat) || '防御'} × (1 − 削防) × (1 − 穿透) × 门槛倍数) > 1 即破防`,
            ratio: roundJudgement(number(progress?.ratio, 0)),
            outcome: broken ? '破防' : '未破防',
          },
          visibility,
        };
      }
      return {
        kind: 'OBJECTIVE_PROGRESS', phase: result === 'reached' ? 'reached' : 'progress', subjectIds: [actorId, targetId].filter(Boolean),
        values: {
          progressKind: text(progress?.progressKind) || 'ATTACK_COUNT',
          attacker: publicEntityName(directory, actorId, event?.actorName), target: publicEntityName(directory, targetId, event?.targetName),
          count: Math.max(0, Math.floor(number(progress?.count, 0))), required: Math.max(0, Math.floor(number(progress?.required, 0))),
          holderSide: text(progress?.holderSide),
        },
        judgement: null, visibility,
      };
    }
    if (kind === 'truce_response') {
      const truce = meta?.truce || {};
      return {
        kind: 'TRUCE', phase: result === 'accepted' ? 'accepted' : result === 'declined' ? 'declined' : 'pending',
        subjectIds: [], values: {
          proposer: text(truce?.proposer), proposerSide: text(truce?.proposerSide), responderSide: text(truce?.responderSide),
          round: Math.max(0, Math.floor(number(truce?.round, 0))),
        },
        judgement: null, visibility: { player: 'FULL', ai: 'FULL' },
      };
    }
    // 元素积蓄（V8 阶段 5，BattleRuntime element_accum）：只叙述失控、自爆、被打断；开启与放出是行动本身，增长、维持、撤掉不写（噪音）。
    if (kind === 'element_accum') {
      const accum = meta?.elementAccum || {}, phase = text(accum.phase);
      if (!['overflow', 'burst', 'interrupt'].includes(phase)) return null;
      const hits = Array.isArray(accum.hits) ? accum.hits : [];
      return {
        kind: 'ELEMENT_ACCUM', phase, subjectIds: [actorId].filter(Boolean),
        values: {
          unit: publicEntityName(directory, actorId, event?.actorName),
          by: accum.byActorId ? publicEntityName(directory, accum.byActorId, '') : '',
          reason: text(accum.reason),
          before: Math.round(number(accum.before, 0)), after: Math.round(number(accum.after, 0)), control: Math.round(number(accum.control ?? accum.C, 0)),
          victims: hits.filter(hit => number(hit?.dealt, 0) > 0 || number(hit?.absorbed, 0) > 0).map(hit => publicEntityName(directory, text(hit?.id), '')).filter(Boolean),
        },
        judgement: null, visibility,
      };
    }
    if (kind === 'meditation_interrupted') {
      return {
        kind: 'MEDITATION', phase: 'interrupted', subjectIds: [actorId].filter(Boolean),
        values: { unit: publicEntityName(directory, actorId, event?.actorName), by: publicEntityName(directory, meta?.meditation?.byActorId, meta?.meditation?.byActorName) },
        judgement: null, visibility,
      };
    }
    if ((kind === 'state_apply' || kind === 'state_replace') && isMeditationEvent(event)) {
      return { kind: 'MEDITATION', phase: 'started', subjectIds: [targetId || actorId].filter(Boolean),
        values: { unit: publicEntityName(directory, targetId || actorId, event?.targetName || event?.actorName) }, judgement: null, visibility };
    }
    if ((kind === 'state_tick' || kind === 'resource_change') && isMeditationEvent(event) && number(event?.delta ?? meta?.delta, 0) > 0) {
      return { kind: 'MEDITATION', phase: 'recovered', subjectIds: [targetId || actorId].filter(Boolean),
        values: { unit: publicEntityName(directory, targetId || actorId, event?.targetName || event?.actorName), resource: resourceName(event), amount: number(event?.delta ?? meta?.delta, 0) },
        judgement: null, visibility };
    }
    if (kind === 'pass' && text(event?.actionType).toUpperCase() === 'FEINT') {
      // 藏起来的佯装（feintConcealed）：玩家这边只是一次蓄力架势。
      if (feintConcealed(actorId, (Array.isArray(meta?.feint?.seenBy) ? meta.feint.seenBy : []).map(text))) {
        return { kind: 'CHARGE_POSE', phase: 'posed', subjectIds: [actorId].filter(Boolean),
          values: { skill: playerSafeText(text(meta?.feint?.skill), directory) }, judgement: null, visibility };
      }
      return { kind: 'FEINT', phase: 'declared', subjectIds: [actorId].filter(Boolean),
        values: { skill: playerSafeText(text(meta?.feint?.skill), directory), seenBy: mechanicNames(directory, meta?.feint?.seenBy) }, judgement: null, visibility };
    }
    if (kind === 'charge_interrupt' && text(event?.ruleCode) === 'FEINT_ENDED') {
      if (feintConcealed(actorId, currentFeintConceal.seenByAction.get(text(event?.actionId || event?.sourceActionId)))) {
        return { kind: 'CHARGE_POSE', phase: 'withdrawn', subjectIds: [actorId].filter(Boolean),
          values: { skill: playerSafeText(text(event?.actionName), directory) }, judgement: null, visibility };
      }
      return { kind: 'FEINT', phase: 'unmet', subjectIds: [actorId].filter(Boolean),
        values: { skill: playerSafeText(text(event?.actionName), directory) }, judgement: null, visibility };
    }
    if (kind === 'clash') {
      const ratio = roundJudgement(meta?.clashRatio), threshold = roundJudgement(meta?.clashThreshold);
      return {
        kind: 'CLASH', phase: result || text(meta?.clashResult).toLowerCase(), subjectIds: [actorId, targetId].filter(Boolean),
        // 佯装迎击时运行时把保留的招式名带上「（佯装蓄力）」后缀，句子里已经写了「佯装时保留的」，去掉免得重复。
        values: { move: playerSafeText(text(meta?.moveName), directory).replace(meta?.feintMeet === true ? /（佯装蓄力）$/u : /$^/u, ''), incomingMove: playerSafeText(text(meta?.incomingMoveName), directory),
          // 藏起来的佯装被冲上来：玩家这边就是一次普通的对轰。
          feintMeet: meta?.feintMeet === true && !feintConcealed(actorId) },
        judgement: {
          check: '对轰',
          inputs: { ...(Number.isFinite(ratio) ? { 威力比: ratio } : {}), ...(Number.isFinite(threshold) ? { 门槛: threshold } : {}), 赶上时机: meta?.clashInTime !== false },
          rule: '来得及出手时，威力比过门槛压过对方，接近门槛势均力敌，不到则被压过；来不及就落空',
          ratio: Number.isFinite(ratio) ? ratio : null,
          outcome: clashResultTexts[result] || result,
        },
        visibility,
      };
    }
    if (kind === 'preempt') {
      return {
        kind: 'PREEMPT', phase: result, subjectIds: [actorId, targetId].filter(Boolean),
        values: { move: playerSafeText(text(meta?.moveName), directory), incomingMove: playerSafeText(text(meta?.incomingMoveName), directory) },
        judgement: {
          check: '抢先',
          inputs: { 更快: meta?.faster === true, ...(Number.isFinite(Number(meta?.margin)) ? { 时机差: roundJudgement(meta.margin) } : {}) },
          rule: '比对方先出手，并让对方这一招打不出来（被控住、倒下或被封住）才算拦下',
          ratio: null,
          outcome: preemptResultTexts[result] || result,
        },
        visibility,
      };
    }
    /* 两档距离（T25）：开场站位、突进（赶路时间的演算）、前压 / 后撤、位移改站位。突进只给赶路时间与倍数，不露双方敏捷（敌方隐藏面板）。 */
    if (kind === 'position_opening') {
      return { kind: 'POSITION', phase: 'opening', subjectIds: [],
        values: { front: mechanicNames(directory, meta?.front), back: mechanicNames(directory, meta?.back), ambush: meta?.ambush === true },
        judgement: null, visibility: { player: 'FULL', ai: 'FULL' } };
    }
    if (kind === 'position_advance') {
      const travel = roundJudgement(meta?.travel), ratio = roundJudgement(meta?.ratio), own = roundJudgement(meta?.ownWindup);
      const flank = meta?.flank === true, detour = roundJudgement(meta?.detour);
      return { kind: 'POSITION', phase: 'advance', subjectIds: [actorId, targetId].filter(Boolean),
        values: { attacker: publicEntityName(directory, actorId, event?.actorName), target: publicEntityName(directory, targetId, event?.targetName), ...(flank ? { flank: true } : {}) },
        judgement: {
          check: flank ? '绕后' : '突进',
          inputs: { ...(Number.isFinite(own) ? { 招式前摇: own } : {}), ...(Number.isFinite(roundJudgement(meta?.base)) ? { 赶路基准: roundJudgement(meta.base) } : {}),
            ...(Number.isFinite(ratio) && ratio > 0 ? { 敏捷倍数: ratio } : {}), ...(flank && Number.isFinite(detour) ? { 绕路: detour } : {}),
            ...(flank && Number.isFinite(roundJudgement(meta?.detourRatio)) ? { 绕路敏捷倍数: roundJudgement(meta.detourRatio) } : {}) },
          rule: flank
            ? '绕后：比目标快才绕得过去，绕到侧后多走一段（赶路基准的一半 × 敏捷倍数），目标看不到这一段、反应再打七折；它的队友看得到一半；打完双方都在前'
            : '近身攻击打不贴身的目标要先突进：赶路时间 = 赶路基准 × 目标敏捷 ÷ 自己敏捷（0.5～2 倍），加在前摇上，对方在这段时间里能应对；打完双方都在前',
          ratio: null,
          outcome: Number.isFinite(travel) ? `${flank ? '绕后，共' : '赶路 '}${displayNumber(travel)}` : flank ? '绕后' : '突进',
        },
        visibility: { player: 'FULL', ai: 'FULL' } };
    }
    if (kind === 'position_pursuit') {
      return { kind: 'POSITION', phase: 'pursuit', subjectIds: [actorId, targetId].filter(Boolean),
        values: { pursuer: publicEntityName(directory, actorId, event?.actorName), unit: publicEntityName(directory, targetId, event?.targetName) },
        judgement: null, visibility: { player: 'FULL', ai: 'FULL' } };
    }
    // 虚招（T32）：晃到了（目标白付一次应对、真招来时应对窗口减半）或被看破。
    if (kind === 'feint_strike') {
      const fooled = meta?.fooled === true, chance = roundJudgement(meta?.chance);
      return { kind: 'FEINT_STRIKE', phase: fooled ? 'fooled' : 'seen', subjectIds: [actorId, targetId].filter(Boolean),
        values: { attacker: publicEntityName(directory, actorId, event?.actorName), target: publicEntityName(directory, targetId, event?.targetName) },
        judgement: { check: '看破虚招', inputs: { ...(Number.isFinite(chance) ? { 看破概率: chance } : {}) },
          rule: '虚招先作势晃一下：目标没看破就被晃出一次应对（白付一次格挡的体力），真招来时应对窗口减半；看破了就照常，虚招白花。看得越清、精神系、见过越多骗招越容易看破',
          ratio: null, outcome: fooled ? '没看破' : '看破' },
        visibility: { player: 'FULL', ai: 'FULL' } };
    }
    // 看穿来招（T34 11-19）：看穿了对方这一招，应对从对方起手就开始，放出照常来不及的魂技。
    if (kind === 'foresee') {
      const chance = roundJudgement(meta?.chance);
      return { kind: 'FORESEE', phase: 'foresaw', subjectIds: [actorId, targetId].filter(Boolean),
        values: { reactor: publicEntityName(directory, actorId, event?.actorName), attacker: publicEntityName(directory, targetId, event?.targetName), skill: String(meta?.skillName || '') },
        judgement: { check: '看穿来招', inputs: { ...(Number.isFinite(chance) ? { 看穿概率: chance } : {}), 照常窗口: roundJudgement(meta?.plainWindow), 看穿后窗口: roundJudgement(meta?.window), 魂技前摇: roundJudgement(meta?.skillWindup) },
          rule: '看穿了来招，就从对方起手那一刻开始应对：窗口加上这一招的全部前摇，照常来不及的魂技也放得出。交手越多、精神系、精神力压过对方、见过这一招越容易看穿',
          ratio: null, outcome: '看穿' },
        visibility: { player: 'FULL', ai: 'FULL' } };
    }
    // 冲后排要过前排这一关（12-30）：伸手拦比快慢；隔空拦。几率不露（敌方隐藏面板）。
    if (kind === 'front_line') {
      return { kind: 'POSITION', phase: result === 'held' ? 'front_held' : 'front_passed', subjectIds: [actorId, targetId].filter(Boolean),
        values: { blocker: publicEntityName(directory, actorId, event?.actorName), attacker: publicEntityName(directory, targetId, event?.targetName), protected: playerSafeText(text(meta?.protectedName), directory), ...(meta?.flank === true ? { flank: true } : {}) },
        judgement: null, visibility: { player: 'FULL', ai: 'FULL' } };
    }
    // 守着谁就站到谁身边（12-31）。
    if (kind === 'guard_follow') {
      return { kind: 'POSITION', phase: 'guard_follow', subjectIds: [actorId, targetId].filter(Boolean),
        values: { guard: publicEntityName(directory, actorId, event?.actorName), ward: publicEntityName(directory, targetId, event?.targetName), position: text(meta?.position) },
        judgement: null, visibility: { player: 'FULL', ai: 'FULL' } };
    }
    if (kind === 'rush_stop') {
      return { kind: 'POSITION', phase: result === 'stopped' ? 'rush_stopped' : result === 'weakened' ? 'rush_weakened' : 'rush_through', subjectIds: [actorId, targetId].filter(Boolean),
        values: { blocker: publicEntityName(directory, actorId, event?.actorName), attacker: publicEntityName(directory, targetId, event?.targetName), protected: playerSafeText(text(meta?.protectedName), directory), move: playerSafeText(text(meta?.moveName), directory) },
        judgement: null, visibility: { player: 'FULL', ai: 'FULL' } };
    }
    if (kind === 'position_shift') {
      return { kind: 'POSITION', phase: 'shift', subjectIds: [targetId].filter(Boolean),
        values: { unit: publicEntityName(directory, targetId, event?.targetName), position: text(meta?.position), positionType: text(meta?.positionType) },
        judgement: null, visibility: { player: 'FULL', ai: 'FULL' } };
    }
    if ((kind === 'state_apply') && ['POSITION_MOVED', 'POSITION_ALREADY'].includes(text(meta?.resolutionReason))) {
      return { kind: 'POSITION', phase: text(meta?.position) === '后' ? 'retreat' : 'press', subjectIds: [targetId || actorId].filter(Boolean),
        values: { unit: publicEntityName(directory, targetId || actorId, event?.targetName || event?.actorName), moved: text(meta?.resolutionReason) === 'POSITION_MOVED' },
        judgement: null, visibility: { player: 'FULL', ai: 'FULL' } };
    }
    if (kind === 'referee') {
      return { kind: 'REFEREE', phase: text(meta?.refereeMode).toLowerCase() || result, subjectIds: [actorId, targetId].filter(Boolean),
        values: { reasonText: playerSafeText(text(meta?.reasonText), directory) }, judgement: null, visibility: { player: 'FULL', ai: 'FULL' } };
    }
    return null;
  }

  // 罢手的一句话（战报事实、AI 摘要、界面同意后补发的摘要共用这一个写法）。
  function truceSentence(phase = '', proposer = '', proposerSide = '', responderSide = '') {
    const sideLabel = side => side === 'team_player' ? '我方' : side === 'team_enemy' ? '敌方' : '';
    const proposerName = text(proposer) || sideLabel(proposerSide) || '对方';
    const responder = sideLabel(responderSide) || '对方';
    if (phase === 'accepted') return `${responder}同意了${proposerName}的罢手提议`;
    if (phase === 'declined') return `${responder}拒绝了${proposerName}的罢手提议`;
    return `${proposerName}提议罢手，等待回应`;
  }

  /* 蓄力被放下（T26 第 3b 批）：运行时的 charge_interrupt 按原因写，不再一律「被中止」。
     佯装的蓄力是不是佯装，看它的动作 id 是不是一次佯装行动（build 开头从账本收进 currentFeintActionIds）。 */
  let currentFeintActionIds = new Set();
  /* 佯装对玩家藏不藏（T26 第 3c 批，11-18 用户拍板「战中意图也不该看吧」）：敌方的佯装，我方没人看破、战斗还没结束、给玩家看时，
     它就只是一次「摆出蓄力的架势」——是佯装、有没有人冲上来、拿保留的招迎击，这些都不写；战斗结束后解锁。
     build 开头填：active（这次构建要不要藏）、seenByAction（佯装动作 id → 看破者 id）、seenByActor（行动者 → 最近一次佯装的看破者）、directory。 */
  let currentFeintConceal = { active: false, seenByAction: new Map(), seenByActor: new Map(), directory: new Map() };
  function feintConcealed(actorId = '', seenBy = null) {
    if (!currentFeintConceal.active) return false;
    const directory = currentFeintConceal.directory;
    if (text(entityEntry(directory, actorId)?.side) !== 'enemy') return false;
    const seers = Array.isArray(seenBy) ? seenBy : currentFeintConceal.seenByActor.get(text(actorId)) || [];
    return !seers.some(id => text(entityEntry(directory, id)?.side) === 'player');
  }
  // 藏起来的佯装保留的那一招叫「X（佯装蓄力）」（BattlePreview chargeMeetSkill）：给玩家的文字去掉后缀；佯装这一动作写成蓄力架势。
  function concealFeintName(value = '', event = {}) {
    const line = String(value ?? '');
    if (!currentFeintConceal.active || !/佯装蓄力/.test(line) || !feintConcealed(text(event?.actorId))) return line;
    return line.replace(/（佯装蓄力）/g, '').replace(/佯装蓄力·?/g, '蓄力');
  }
  function chargeInterruptText(event = {}, actor = '', action = '') {
    const code = text(event?.ruleCode);
    const feintActionId = text(event?.actionId || event?.sourceActionId);
    const feint = currentFeintActionIds.has(feintActionId) && !feintConcealed(event?.actorId, currentFeintConceal.seenByAction.get(feintActionId));
    const skill = action ? `【${action}】` : '';
    if (code === 'CHARGE_ABANDONED_TO_ANSWER') return feint ? `${actor}收起佯装${skill}，转去应对` : `${actor}放下蓄力中的${skill}，转去应对`;
    if (code === 'CHARGE_CUT_SHORT_TO_ANSWER') {
      const scale = number(event?.meta?.hastyScale, 0);
      return `${actor}中断蓄力转去应对，${skill}仓促出手${scale > 0 ? `（威力×${displayNumber(scale)}，下一次行动放出）` : ''}`;
    }
    if (code === 'CHARGE_INTERRUPTED_BY_PARTNER') return `${actor}的融合蓄力因搭档转去应对而中断`;
    if (code === 'CHARGE_INTERRUPTED_BY_SILENCE') return `${actor}被封住魂技，${skill}的蓄力中断`;
    if (code === 'CHARGE_INTERRUPTED_BY_DISARM') return `${actor}被缴械，${skill}的蓄力中断`;
    if (code === 'CHARGE_INTERRUPTED_BY_RECALL') return `${actor}魂力耗尽、武魂回收，${skill}的蓄力中断`;
    if (code === 'CHARGE_ACTOR_UNAVAILABLE') return `${actor}失去行动能力，${skill}的蓄力中断`;
    if (code === 'CHARGE_RELEASE_NO_LEGAL_TARGET') return `${actor}蓄满的${skill}找不到可打的目标，落空`;
    if (code === 'CHARGE_THROWN_TO_MEET') return feint ? `${actor}亮出佯装时保留的${skill}迎击来袭` : `${actor}把蓄力中的${skill}提前放出迎击`;
    if (code === 'FEINT_ENDED') return `${actor}收回佯装时保留的${skill || '魂技'}，没人冲上来`;
    return `${actor}的${skill || '蓄力'}被中止`;
  }

  function summarizeMechanicEvent(event = {}, directory = new Map(), actor = '', target = '') {
    const mechanic = buildMechanic(event, directory);
    if (!mechanic) return '';
    const values = mechanic.values || {};
    const sideLabel = side => side === 'team_player' ? '我方' : side === 'team_enemy' ? '敌方' : '';
    if (mechanic.kind === 'ENGAGEMENT_TERMS') {
      const parts = [
        values.不还手?.length ? `${values.不还手.join('、')}不还手` : '',
        values.只硬接?.length ? `${values.只硬接.join('、')}只硬接` : '',
        ...Object.entries(values.压制修为 || {}).map(([name, level]) => `${name}压制修为至${level}级`),
        values.全体限魂技 > 0 ? `只准用前${values.全体限魂技}个魂技` : '',
        ...Object.entries(values.限魂技 || {}).map(([name, cap]) => `${name}只用前${cap}个魂技`),
      ].filter(Boolean);
      return parts.length ? `交手约定：${parts.join('，')}` : '交手约定已生效';
    }
    if (mechanic.kind === 'OBJECTIVE_PROGRESS') {
      return `${values.attacker || actor}对${values.target || target}已出手${values.count}次${values.required > 0 ? `（约定${values.required}次）` : ''}${mechanic.phase === 'reached' ? '，已出满约定次数' : ''}`;
    }
    if (mechanic.kind === 'GUARD_BREAK') {
      const ratio = displayNumber(mechanic.judgement?.ratio || 0);
      return mechanic.phase === 'broken'
        ? `${values.attacker || actor}破了${values.target || target}的防（破防比值${ratio}，过了门槛）`
        : `${values.target || target}守住了${values.attacker || actor}这一击，没被破防（破防比值${ratio}，未过门槛）`;
    }
    if (mechanic.kind === 'TRUCE') return truceSentence(mechanic.phase, values.proposer, values.proposerSide, values.responderSide);
    if (mechanic.kind === 'ELEMENT_ACCUM') {
      const who = values.unit || actor;
      if (mechanic.phase === 'overflow') return `${who}积蓄的元素超过了掌控（积蓄${displayNumber(values.after)}，掌控${displayNumber(values.control)}），再不放出就要失控`;
      if (mechanic.phase === 'burst') return `${who}积蓄的元素失控自爆${values.victims?.length ? `，波及${values.victims.join('、')}` : ''}`;
      return `${who}的元素积蓄被${values.by || '对方'}${values.reason === 'CONTROL' ? '控住' : '重击'}打断，散去一半（${displayNumber(values.before)} → ${displayNumber(values.after)}）`;
    }
    if (mechanic.kind === 'MEDITATION') {
      if (mechanic.phase === 'interrupted') return `${values.unit || actor}的冥想被${values.by || '对方'}打断，回合末只恢复一半`;
      if (mechanic.phase === 'recovered') return `${values.unit || actor}冥想额外恢复${values.resource || '资源'}${displayNumber(values.amount)}点`;
      return `${values.unit || target || actor}坐下冥想`;
    }
    if (mechanic.kind === 'CHARGE_POSE') {
      if (mechanic.phase === 'withdrawn') return `${actor}收起蓄力的架势，没有出手`;
      return `${actor}摆出蓄力${values.skill ? `【${values.skill}】` : ''}的架势`;
    }
    if (mechanic.kind === 'FEINT') {
      if (mechanic.phase === 'unmet') return `${actor}收回佯装时保留的【${values.skill || '魂技'}】，没人冲上来`;
      return `${actor}佯装蓄力${values.skill ? `【${values.skill}】` : ''}${values.seenBy?.length ? `，被${values.seenBy.join('、')}看破` : '，没人看破'}`;
    }
    if (mechanic.kind === 'CLASH') {
      const ratio = mechanic.judgement?.inputs?.威力比, threshold = mechanic.judgement?.inputs?.门槛;
      // 没赶上（late）不比威力，不写比值。
      const numbers = mechanic.phase !== 'late' && Number.isFinite(ratio) ? `（威力比${displayNumber(ratio)}${Number.isFinite(threshold) ? `，门槛${displayNumber(threshold)}` : ''}）` : '';
      const head = values.feintMeet
        ? `${actor}以佯装时保留的【${values.move || '魂技'}】迎击${target}的【${values.incomingMove || '攻击'}】`
        : `${actor}以【${values.move || '魂技'}】对轰${target}的【${values.incomingMove || '攻击'}】`;
      return `${head}，${clashResultTexts[mechanic.phase] || '结果已记录'}${numbers}`;
    }
    if (mechanic.kind === 'PREEMPT') {
      return `${actor}以【${values.move || '魂技'}】抢先${target}的【${values.incomingMove || '攻击'}】，${preemptResultTexts[mechanic.phase] || '结果已记录'}`;
    }
    if (mechanic.kind === 'POSITION') {
      if (mechanic.phase === 'opening') {
        const parts = [values.front?.length ? `${values.front.join('、')}在前` : '', values.back?.length ? `${values.back.join('、')}在后` : ''].filter(Boolean);
        return `开场站位：${parts.join('；') || '双方拉开'}${values.ambush ? '（先攻一方已经贴上去）' : ''}`;
      }
      if (mechanic.phase === 'advance' && values.flank) return `这一击是${values.attacker || actor}绕到${values.target || target}侧后打的（${mechanic.judgement?.outcome || '绕后'}），打完两人缠在一起`;
      if (mechanic.phase === 'advance') return `这一击是${values.attacker || actor}突进到${values.target || target}身前打的（${mechanic.judgement?.outcome || '突进'}），打完两人缠在一起`;
      if (mechanic.phase === 'front_held' && values.flank) return `${values.attacker || target}想从侧面绕过去打${values.protected || '后排'}，被${values.blocker || actor}看破，半路截下`;
      if (mechanic.phase === 'front_passed' && values.flank) return `${values.attacker || target}从侧面绕过了${values.blocker || actor}，直扑${values.protected || '后排'}`;
      if (mechanic.phase === 'front_held') return `${values.blocker || actor}拦住去路，截下了冲向${values.protected || '后排'}的${values.attacker || target}`;
      if (mechanic.phase === 'front_passed') return `${values.blocker || actor}想拦，${values.attacker || target}太快，从他身边擦过去直扑${values.protected || '后排'}`;
      if (mechanic.phase === 'guard_follow') return `${values.guard || actor}跟到${values.position === '后' ? '后排' : '前排'}，守在${values.ward || target}身边`;
      if (mechanic.phase === 'rush_stopped') return `${values.attacker || target}还没冲到${values.protected || '后排'}身前，就被${values.blocker || actor}隔着用${values.move ? `【${values.move}】` : '魂技'}拦了下来`;
      if (mechanic.phase === 'rush_weakened') return `${values.blocker || actor}隔着放${values.move ? `【${values.move}】` : '魂技'}，没拦住冲向${values.protected || '后排'}的${values.attacker || target}，只削掉几分力道`;
      if (mechanic.phase === 'rush_through') return `${values.blocker || actor}隔着放${values.move ? `【${values.move}】` : '魂技'}，没能拦住冲向${values.protected || '后排'}的${values.attacker || target}`;
      if (mechanic.phase === 'pursuit') return `${values.unit || target}贴身后撤，${values.pursuer || actor}趁他转身追了上来`;
      if (mechanic.phase === 'shift') return `${values.unit || target}被${values.positionType ? `【${values.positionType}】` : '位移'}${values.position === '后' ? '挪到了后排' : '拉到了前排'}`;
      if (mechanic.phase === 'retreat') return values.moved ? `${values.unit || actor}后撤，退到后排拉开距离` : `${values.unit || actor}已在后排`;
      return values.moved ? `${values.unit || actor}前压，站到前排` : `${values.unit || actor}已在前排`;
    }
    if (mechanic.kind === 'FEINT_STRIKE') return mechanic.phase === 'fooled'
      ? `${values.attacker || actor}先虚晃一招，${values.target || target}被晃出了应对，真招来时措手不及`
      : `${values.attacker || actor}想虚晃一招，被${values.target || target}看破了`;
    if (mechanic.kind === 'FORESEE') return `${values.reactor || actor}看穿了${values.attacker || target}的来招，抢在前头放出${values.skill ? `【${values.skill}】` : '魂技'}`;
    if (mechanic.kind === 'REFEREE') return values.reasonText || `裁判出手`;
    return '';
  }

  // 机制事实的数字（审计要求每个数字都有来源与推导）。
  function pushMechanicTokens(event = {}, push = () => {}, visibilityMode = 'PLAYER') {
    const mechanic = buildMechanic(event, new Map());
    if (!mechanic) return;
    const values = mechanic.values || {};
    if (mechanic.kind === 'OBJECTIVE_PROGRESS') {
      push(eventNumberToken(event, '已出手次数', values.count, '次', 'OBJECTIVE', 'SET', visibilityMode, {
        operands: [{ name: '攻击记录累计', value: values.count, unit: '次' }], derivationRule: '按攻击记录累计的出手次数' }));
      if (values.required > 0) {
        push(eventNumberToken(event, '约定次数', values.required, '次', 'OBJECTIVE', 'SET', visibilityMode, {
          operands: [{ name: '胜负条件约定', value: values.required, unit: '次' }], derivationRule: '按胜负条件约定的次数' }));
      }
    }
    if (mechanic.kind === 'GUARD_BREAK') {
      const inputs = mechanic.judgement?.inputs || {};
      const numeric = Object.entries(inputs).filter(([, value]) => typeof value === 'number' && Number.isFinite(value))
        .map(([name, value]) => ({ name, value, unit: ['削防', '穿透'].includes(name) ? '比例' : name === '门槛倍数' ? '倍' : '点' }));
      push(eventNumberToken(event, '破防比值', mechanic.judgement?.ratio, '倍', 'JUDGEMENT', 'DIVIDE', visibilityMode, {
        operands: numeric.length ? numeric : [{ name: '破防比值', value: number(mechanic.judgement?.ratio, 0), unit: '倍' }], derivationRule: mechanic.judgement?.rule }));
    }
    if (mechanic.kind === 'CLASH' && Number.isFinite(mechanic.judgement?.inputs?.威力比)) {
      const inputs = mechanic.judgement.inputs;
      push(eventNumberToken(event, '对轰威力比', inputs.威力比, '倍', 'JUDGEMENT', 'COMPARE', visibilityMode, {
        operands: [{ name: '威力比', value: inputs.威力比, unit: '倍' }, ...(Number.isFinite(inputs.门槛) ? [{ name: '门槛', value: inputs.门槛, unit: '倍' }] : [])],
        derivationRule: mechanic.judgement.rule }));
    }
    if (mechanic.kind === 'POSITION' && mechanic.phase === 'advance') {
      const detour = event?.meta?.flank === true ? roundJudgement(event?.meta?.detour) : null;
      const travel = roundJudgement(Number(event?.meta?.travel) - (Number.isFinite(detour) ? detour : 0)), inputs = mechanic.judgement?.inputs || {};
      if (Number.isFinite(travel) && travel > 0) push(eventNumberToken(event, '赶路时间', travel, '点', 'JUDGEMENT', 'MULTIPLY', visibilityMode, {
        operands: Object.entries(inputs).filter(([name]) => !['招式前摇', '绕路', '绕路敏捷倍数'].includes(name)).map(([name, value]) => ({ name, value, unit: name === '敏捷倍数' ? '倍' : '点' })),
        derivationRule: mechanic.judgement?.rule }));
      if (Number.isFinite(detour) && detour > 0) push(eventNumberToken(event, '绕路', detour, '点', 'JUDGEMENT', 'MULTIPLY', visibilityMode, {
        operands: [{ name: '赶路基准的一半', value: roundJudgement(Number(inputs.赶路基准 || 10) / 2), unit: '点' }, { name: '绕路敏捷倍数', value: inputs.绕路敏捷倍数, unit: '倍' }],
        derivationRule: mechanic.judgement?.rule }));
    }
    if (mechanic.kind === 'MEDITATION' && mechanic.phase === 'recovered') {
      // 已由资源变化的数字给出（resource_change 的 RESOURCE token），这里不重复。
    }
  }

  // 公开 DTO 里的机制事实（按可见性投影）：玩家界面与覆盖检查读这里，factRegistry 不进公开 DTO。
  function publicMechanicFacts(factRegistry = [], visibilityMode = 'PLAYER') {
    return (Array.isArray(factRegistry) ? factRegistry : [])
      .filter(fact => fact?.mechanic && typeof fact.mechanic === 'object')
      .map(fact => ({
        factId: text(fact.factId), round: number(fact.round, 0), eventKind: text(fact.eventKind),
        kind: text(fact.mechanic.kind), phase: text(fact.mechanic.phase), summary: text(fact.summary),
        values: cloneValue(fact.mechanic.values || {}),
        judgement: visibilityMode === 'DEVELOPER' || fact.mechanic.visibility?.player !== 'OUTCOME_ONLY'
          ? cloneValue(fact.mechanic.judgement || null)
          : fact.mechanic.judgement ? { check: text(fact.mechanic.judgement.check), outcome: text(fact.mechanic.judgement.outcome) } : null,
      }));
  }

  function summarizeEvent(event = {}, directory = new Map()) {
    const kind = text(event?.eventKind);
    const rawActor = publicEntityName(directory, event?.actorId || event?.actorName, event?.actorName) || '系统';
    const rawTarget = publicEntityName(directory, event?.targetId || event?.targetName, event?.targetName);
    const { actor, target } = reportActorTargetLabels(event, rawActor, rawTarget);
    const targets = unique([
      ...(Array.isArray(event?.targetIds) ? event.targetIds : []),
      event?.targetId,
    ]).map(value => publicEntityName(directory, value, value));
    /* 运行时会把 PASS_OPPORTUNITY 这类动作枚举原样写进 actionName。
       映射只能做在叙述层：fact.actionName 是 findDecisionAnchor 的匹配键，改动它会破坏决策匹配。 */
    const rawActionName = text(event?.actionName || event?.finalActionName || kind);
    const action = playerSafeText(actionKindLabels[rawActionName] || rawActionName, directory) || '行动';
    const result = resultLabel(event);
    const meta = event?.meta && typeof event.meta === 'object' ? event.meta : {};
    const damage = number(event?.appliedDamage ?? meta?.appliedDamage ?? event?.damage ?? meta?.damage, 0);
    const delta = number(event?.delta ?? meta?.delta, 0);
    const shield = number(meta?.amount ?? event?.amount, 0);
    const duration = number(event?.duration ?? meta?.duration, 0);
    const namedState = playerStateDescription(event, directory);
    // 机制事实（T26 第 2 批）先出：交手约定、赌约进度、破防判定、罢手回应、冥想、佯装、对轰、抢先、裁判。
    const mechanicSummary = summarizeMechanicEvent(event, directory, actor, target);
    if (mechanicSummary) return mechanicSummary;
    const sideEffectSummary = summarizeSideEffectEvent(event, directory);
    if (sideEffectSummary) return sideEffectSummary;
    const movement = event?.ruleCode === 'PERSISTENT_STATE_TRANSFER' || meta.source === 'persistent_state_transfer' ? runtime.describeStateMovement(event, {
      entity: (id, fallback) => publicEntityName(directory, id, fallback), state: value => playerStateName(value, directory),
    }) : null;
    if (movement) return movement.summary;
    if (text(event?.actionType) === 'control_opportunity') {
      const controlWindow = runtime.describeControlWindowChange(event, target || actor, namedState);
      if (controlWindow) return controlWindow.summary;
    }
    if (kind === 'action_start' || kind === 'pass') {
      const actionType = text(event?.actionType).toUpperCase();
      const actionRole = text(event?.actionRole).toUpperCase();
      if (actionType === 'PASS_OPPORTUNITY') {
        return ['REACTION', 'COUNTER'].includes(actionRole)
          ? `${actor}没有采取额外应对`
          : `${actor}主动让过这次行动机会`;
      }
      // 佯装蓄力、提议罢手也以 pass 结束本次行动机会，但都不是让过（T26 第 1 批）；罢手的目标是对方全体，不写「作用于N个目标」。
      if (actionType === 'FEINT') return feintConcealed(text(event?.actorId)) ? `${actor}摆出蓄力的架势` : `${actor}佯装蓄力`;
      if (actionType === 'TRUCE') return `${actor}提议罢手`;
      if (kind === 'pass') return `${actor}主动让过这次行动机会`;
      if (actionType === 'WITHDRAW') return `${actor}选择离场（认输或撤离）`;
      if (target === actor && ['DEFEND', 'EVADE', 'OBSERVE'].includes(actionType)) return `${actor}采取【${action}】`;
      if (targets.length > 1) {
        const targetEntries = targets.map(name => entityEntry(directory, name)).filter(Boolean);
        const sameSide = targetEntries.length === targets.length && targetEntries.every(entry => text(entry?.side) === text(event?.actorSide));
        return `${actor}使用【${action}】作用于${sameSide ? '己方' : '敌方'}${targets.length}个目标`;
      }
      /* 目标即自己的动作（让过、防御、观察等）不能写成"指向自己"，那是逻辑错误。 */
      return target && target !== actor
        ? `${actor}使用【${action}】指向${target}`
        : `${actor}采取【${action}】`;
    }
    if (kind === 'charge_start') {
      const remainingCastTime = Math.max(0, number(meta?.remainingCastTime, 0));
      const remainingOpportunities = number(meta?.remainingOpportunityCount, NaN);
      const remainingText = Number.isFinite(remainingOpportunities) && remainingOpportunities > 0
        ? `，还需${remainingOpportunities}个自然行动机会`
        : remainingCastTime > 0 ? '，蓄力仍在进行' : '';
      return `${actor}开始为【${action}】蓄力${target ? `，目标为${target}` : ''}${remainingText}`;
    }
    if (kind === 'charge_progress') {
      const remaining = Math.max(0, number(meta?.remainingCastTime, 0));
      const remainingOpportunities = number(meta?.remainingOpportunityCount, NaN);
      const remainingText = Number.isFinite(remainingOpportunities) && remainingOpportunities > 0
        ? `，还需${remainingOpportunities}个自然行动机会`
        : remaining > 0 ? '，蓄力仍在进行' : '';
      return `${actor}继续为【${action}】蓄力${remainingText}`;
    }
    if (kind === 'dodge') {
      const succeeded = /SUCCESS|evaded|dodge_success/i.test(text(event?.resultState || event?.result));
      // 绕后、夹击（T30）：闪避为什么更难。
      const flanked = number(meta?.flanked, 0) > 0 ? `被绕到侧后，反应打${Math.round((1 - number(meta.flanked, 0)) * 10)}折` : '';
      const pincer = number(meta?.pincerCut, 0) > 0 ? `这回合已被另一人近身缠住，闪避 −${Math.round(number(meta.pincerCut, 0) * 100)}%` : '';
      const why = [flanked, pincer].filter(Boolean).join('；');
      if (why && target && target !== actor) return succeeded ? `${actor}${why}，仍闪开了${target}的攻势` : `${actor}${why}，没能避开${target}的攻势`;
      return target && target !== actor
        ? succeeded
          ? `${actor}成功闪开${target}的攻势`
          : `${actor}尝试闪避${target}的攻势，但未能直接避开`
        : succeeded
          ? `${actor}的闪避姿态生效`
          : `${actor}进入闪避姿态，但未能直接避开攻势`;
    }
    // 卸力（T31）：偏开多少、对方失衡；拨不开就整招挨上。
    // 人盾（T33）：拿困住的敌人挡。
    if (kind === 'defend' && meta?.humanShield === true) return `${actor}把被困住的${String(meta?.shieldName || '敌人')}拽到身前，挡下了${target && target !== actor ? target : '对方'}的这一击`;
    // 卖破绽（T32）：没看穿的来者——硬挨这一击，换来必开的反击（11-19 不再格挡）；看穿的——当普通架势接住。
    if (kind === 'defend' && meta?.baitTaken === true) return `${target && target !== actor ? target : '对方'}冲着${actor}卖的破绽打来，${actor}故意不躲、硬挨下这一击，换来了还手的空当`;
    if (kind === 'defend' && meta?.baitConsumed === true) return `${target && target !== actor ? target : '对方'}看穿了${actor}卖的破绽，仍正面打来，${actor}早有准备，稳稳接住并抓住了还手的空当`;
    if (kind === 'defend' && meta?.deflect === true) {
      const by = target && target !== actor ? target : '对方';
      if (meta.deflectFailed === true) return `${actor}想卸开${by}的攻势，但力量差太多（力量比 ${Math.round(number(meta.strengthRatio, 0) * 100) / 100}）没拨开，整招挨上`;
      return `${actor}${meta.deflectArt ? `运起${meta.deflectArt}，` : ''}以【卸力】拨开${by}的攻势，偏开${Math.round(number(meta.deflected, 0) * 1000) / 10}%${number(meta.unbalance, 0) > 0 ? `，${by}失衡露出空当` : ''}`;
    }
    if (kind === 'defend' || kind === 'guard') {
      const damageMultiplier = number(meta?.damageMultiplier, NaN);
      /* 原文"将本次伤害压至X%"有三重歧义：压到还是压掉、基数是什么、是系数还是实际结果。
         防御事件写在伤害结算之前，这里的倍率是姿态系数（后续若命中才会应用），
         必须把"减免比例"和"这是姿态而非已结算"都说清楚。 */
      const mitigation = Number.isFinite(damageMultiplier) && damageMultiplier >= 0 && damageMultiplier <= 1
        ? `，姿态可将后续承受的伤害减免${Math.round((1 - damageMultiplier) * 1000) / 10}%`
        : '，防御姿态已建立';
      return target && target !== actor
        ? `${actor}以【${action}】应对${target}的攻势${mitigation}`
        : `${actor}进入【${action}】姿态${mitigation}`;
    }
    if (kind === 'reaction_window') return `${actor}的即时反应机会${/FAILURE|unavailable/i.test(text(event?.resultState || event?.result)) ? '不可用' : '已建立'}`;
    if (kind === 'counter_window') {
      const opened = !/FAILURE|missed/i.test(text(event?.resultState || event?.result));
      /* "未能成立"不说原因，AI 与玩家都无法理解。反击窗口是概率判定，
         probability/roll 都在 meta 里，如实给出成功率与判定结果即可，不需要编原因。 */
      const probability = number(meta?.probability, NaN);
      const chance = Number.isFinite(probability) && probability > 0 && probability <= 1
        ? `（触发概率${Math.round(probability * 1000) / 10}%）`
        : '';
      const source = target && target !== actor ? `对${target}的` : '';
      return opened
        ? `${actor}${source ? `获得${source}反击机会` : '获得反击机会'}${chance}`
        : `${actor}未能抓住${source || ''}反击机会${chance}，判定未通过`;
    }
    if (kind === 'counter') return /declined|放弃/i.test(`${event?.result} ${action}`)
      ? `${actor}放弃对${target || '来源攻击者'}的反击`
      : `${actor}以【${action}】反击${target || '来源攻击者'}`;
    if (kind === 'hit_result') {
      if (event?.ruleCode === 'RULE_DEFENSE_BLOCK_CONSUMED') return `${target || '目标'}的免伤效果挡下${actor}的【${action}】，消耗1次免伤，本段未扣减生命`;
      const deathSave = deathSaveText(event);
      if (meta?.unpenetrated === true && !(damage > 0)) return `${actor}以【${action}】命中${target || '目标'}，但没能破防，生命未减`;
      if (damage > 0) {
        const defenseMultiplier = typeof meta?.defenseMultiplier === 'number' ? meta.defenseMultiplier : NaN;
        const shieldAbsorb = number(meta?.shieldAbsorb, 0);
        const reductions = [];
        if (Number.isFinite(defenseMultiplier) && defenseMultiplier >= 0 && defenseMultiplier < 1) {
          reductions.push(`经防御修正按${Math.round(defenseMultiplier * 1000) / 10}%结算`);
        }
        if (shieldAbsorb > 0) reductions.push(`护盾另吸收${Math.round(shieldAbsorb)}点`);
        if (meta?.intentLethalPrevented === true) reductions.push('非致命限制保留了目标生命');
        if (deathSave) reductions.push(deathSave);
        // 属性相生相克（T28）：克制 / 被克 / 组合 / 相生 / 属性隔绝。
        const element = meta?.element && typeof meta.element === 'object' ? meta.element : null;
        if (element) {
          const parts = [];
          if (element.relation === 'COUNTER' && !element.isolated) parts.push(`${element.attack}克${element.defense}`);
          if (element.relation === 'COUNTER' && element.isolated) parts.push(`${element.attack}克${element.defense}被属性隔绝挡下`);
          if (element.relation === 'COUNTERED') parts.push(`${element.attack}被${element.defense}克`);
          if (Array.isArray(element.elements) && element.elements.length > 1) parts.push(`${element.elements.join('')}${element.elements.length}元素合一${Array.isArray(element.specials) && element.specials.length ? `（${element.specials.join('、')}相成）` : ''}`);
          if (element.generator) parts.push(`${element.generator}生${element.elements?.[0] || ''}`);
          if (parts.length) reductions.unshift(`${parts.join('，')}，伤害按${Math.round(number(element.multiplier, 1) * 100)}%计`);
        }
        // 夹击（T30）：这回合已被另一人近身缠住，更难躲。
        if (number(meta?.pincerCut, 0) > 0) reductions.unshift(`${target || '目标'}这回合已被另一人近身缠住、更难躲开`);
        return `${actor}以【${action}】命中${target || '目标'}，实际扣减${damage}点生命`
          + (reductions.length ? `（${reductions.join('；')}）` : '');
      }
      if (/miss/i.test(text(event?.result))) {
        /* 未命中事件的 meta 不带 damageType（只有命中分支才写），
           所以无法判断是近身还是远程——不能沿用"落点偏离"这种暗示投射物的措辞，
           那会让 AI 把近身攻击写成投掷。改用不预设攻击方式的中性表述。
           primaryOutcome 能区分"被闪避"与"单纯没打中"，这一点是可靠的。 */
        const dodged = text(meta?.primaryOutcome) === 'dodged' ||
          text(event?.primaryOutcome) === 'dodged';
        return dodged
          ? `${actor}的【${action}】被${target || '目标'}闪开`
          : `${actor}的【${action}】未能命中${target || '目标'}`;
      }
      if (deathSave) return `${actor}的【${action}】命中${target || '目标'}，${target || '目标'}${deathSave}`;
      if (number(meta?.shieldAbsorb, 0) > 0) {
        if (meta?.intentLethalPrevented === true) return `${actor}的【${action}】命中${target || '目标'}，护盾吸收${Math.round(number(meta.shieldAbsorb, 0))}点，非致命限制阻止继续扣血`;
        return `${actor}的【${action}】命中${target || '目标'}，伤害被护盾完全吸收${Math.round(number(meta.shieldAbsorb, 0))}点`;
      }
      if (meta?.intentLethalPrevented === true) return `${actor}的【${action}】命中${target || '目标'}，非致命限制阻止继续扣血`;
      return `${actor}的【${action}】命中${target || '目标'}，但未造成有效伤害`;
    }
    if (kind === 'state_tick') {
      if (isMissingSustainEffectDiagnostic(event)) {
        const reason = playerSafeText(meta?.reason || meta?.resolutionReason || '', directory);
        const summaryReason = reason.replace(/^技能声明维持消耗[，,]\s*但\s*/, '');
        return `${actor}的【${action}】未登记维持费用${summaryReason ? `：${summaryReason}` : ''}`;
      }
      if (
        text(event?.actionType).toUpperCase() === 'RELEASE_SKILL' &&
        text(event?.ruleCode) === 'SUSTAIN_COST_ATTACHED' &&
        text(event?.result) === 'attached' &&
        text(event?.resultState).toUpperCase() === 'SUCCESS'
      ) {
        const { costDescription } = runtime.describeSustainCostAttachment(event);
        return `${actor}的【${action}】已登记维持费用（${formatTextNumbers(costDescription)}），待回合末结算`;
      }
      const sustainBreakSummary = summarizeSustainBreakEvent(event, directory);
      if (sustainBreakSummary) return sustainBreakSummary;
      if (isHealingStateTick(event)) {
        const recovery = Math.max(0, number(event?.delta ?? meta?.delta ?? meta?.amount, 0));
        return recovery > 0
          ? `${target || actor}受到【${namedState || action}】的持续影响，恢复${recovery}点生命`
          : `${target || actor}结算【${namedState || action}】的持续恢复`;
      }
      return damage > 0
        ? `${target || actor}受到【${namedState || action}】的持续影响，损失${damage}点生命`
        : `${target || actor}结算【${namedState || action}】的持续效果`;
    }
    if (kind === 'resource_change' || kind === 'round_recover') {
      return resourceChangeSummary(event);
    }
    if (kind === 'action_cost') return `${actor}为【${action}】支付资源`;
    if (kind === 'shield_create') return `${actor}通过【${action}】为${target || actor}建立${shield}点护盾`;
    if (kind === 'shield_absorb') return `${target || actor}的护盾吸收${Math.abs(delta || shield)}点伤害`;
    if (kind === 'shield_break') {
      const amount = Math.max(0, number(meta?.amount ?? event?.amount ?? -delta, 0));
      const remaining = Math.max(0, number(meta?.remainingShield, 0));
      const shieldName = playerSafeText(meta?.stateName || action || '护盾', directory);
      if (text(meta?.source) === 'shield_window_expiry' || /expired/i.test(text(event?.result))) {
        return `${target || actor}的【${shieldName}】到期，${amount}点剩余护盾消散`;
      }
      return remaining > 0
        ? `${target || actor}的护盾吸收${amount}点伤害，剩余${remaining}点`
        : `${target || actor}的护盾吸收${amount}点伤害后破裂`;
    }
    if (event?.ruleCode === 'MECHANISM_GRANT_USE_CONSUMED') {
      return runtime.describeGrantedStateUse(event, target || actor, playerSafeText(meta?.before?.来源技能 || meta?.grantSourceActionName || namedState || '授予效果', directory)).summary;
    }
    if (event?.ruleCode === 'MECHANISM_GRANT_EXPIRED') {
      return runtime.describeGrantedStateExpiry(event, target || actor, action || namedState || '授予效果').summary;
    }
    // 武魂回收（魂力触底，BattleRuntime settleSoulExhaustion）进入、解除，受伤出局（settleHitInjuries：身亡、昏迷、比赛重伤下场）各一句。
    if (['SOUL_EXHAUSTED', 'SOUL_EXHAUST_LIFTED', 'INJURY', 'INJURY_HEAL'].includes(text(event?.ruleCode)) && text(meta?.reasonText)) return playerSafeText(meta.reasonText, directory);
    // 认输与撤离: leaving the battle reads as its own sentence.
    if (kind === 'state_apply' && meta?.leftBattle === true && text(meta?.reasonText)) return playerSafeText(meta.reasonText, directory);
    if (kind === 'state_apply' || kind === 'state_replace') {
      const outcome = resultLabel(event);
      const receiver = target || actor;
      const application = stateApplicationText(event, namedState || '状态');
      if (rejectedStateApplication(event) && ['失败', '被抵抗', '免疫', '已阻断', '未产生效果'].includes(outcome)) {
        return `${actor}试图用【${action}】让${receiver}${application}，但${outcome}`;
      }
      if (rejectedStateApplication(event)) {
        return `${receiver}的【${namedState || '状态'}】生效结果未记录，无法确认是否生效`;
      }
      if (kind === 'state_replace') {
        return `${actor}通过【${action}】更新${receiver}的【${namedState || '状态'}】${duration > 0 ? `，持续${duration}回合` : ''}`;
      }
      return `${actor}用【${action}】让${receiver}${application}${duration > 0 ? `，持续${duration}回合` : ''}`;
    }
    if (kind === 'state_remove') {
      const removedNames = persistentRemovalStateNames(event, directory);
      if (removedNames !== null) {
        return removedNames.length
          ? `${target || actor}移除${removedNames.map(name => `【${name}】`).join('、')}`
          : `${target || actor}完成持续净化（被移除状态名称未记录）`;
      }
      return `${target || actor}移除【${namedState || action}】`;
    }
    // 破坏控制物（T29）：砸一下、砸碎。
    if (kind === 'control_strike') {
      const name = String(meta?.stateName || action || '控制');
      if (meta?.broken === true) return `${actor}砸碎了${actor === target ? '困住自己的' : `${target}身上的`}【${name}】`;
      if (Number.isFinite(Number(meta?.after))) return `${actor}砸向${actor === target ? '困住自己的' : `${target}身上的`}【${name}】，耐久 ${Math.round(Number(meta.before))} → ${Math.round(Number(meta.after))}（共 ${Math.round(Number(meta.durability))}）`;
      return `${actor}要砸的【${name}】已经不在了`;
    }
    // 收招（11-20）：对方迎上来对轰占不到便宜，收住这一招。
    if (kind === 'pull_back') return text(event?.ruleCode) === 'PULL_BACK_RETARGET'
      ? `${actor}看${publicEntityName(directory, meta?.fromId || meta?.fromName, meta?.fromName) || '对方'}迎上来对轰占不到便宜，把【${String(meta?.moveName || '这一招')}】转向${target}`
      : `${actor}看${target}迎上来对轰占不到便宜，收住了【${String(meta?.moveName || action || '这一招')}】`;
    // 道具破坏（11-19）：砸一下、砸坏。
    if (kind === 'gear_strike') {
      const name = String(meta?.gearName || action || '装备');
      if (meta?.broken === true) return `${actor}砸坏了${target}的【${name}】`;
      if (Number.isFinite(Number(meta?.after))) return `${actor}砸向${target}的【${name}】，耐久 ${Math.round(Number(meta.before))} → ${Math.round(Number(meta.after))}`;
      return `${actor}要砸的【${name}】已经不在了`;
    }
    if (kind === 'state_expire' && event.ruleCode === 'CONTROL_WAKE_ON_HIT') return `${target || actor}挨了打，【${namedState || action}】解除了`;
    if (kind === 'state_expire' && event.ruleCode === 'CONTROL_BROKEN') return `${target || actor}的【${namedState || action}】被${String(meta?.by || '人')}砸碎，解除了`;
    if (kind === 'state_expire') return event.ruleCode === 'STATE_WINDOW_EXPIRED' && Object.hasOwn(meta, 'remainingStateNames')
      ? runtime.describeObservedStateExpiry(event, target || actor, namedState || action).summary : `${target || actor}的【${namedState || action}】到期`;
    if (kind === 'charge_interrupt') return chargeInterruptText(event, actor, action);
    if (kind === 'summon_create') {
      const summonName = publicEntityName(directory, meta?.summonKey || event?.targetId, meta?.summonName || event?.targetName || '召唤物');
      return `${actor}通过【${action}】召唤${summonName}`;
    }
    if (kind === 'summon_end') return `${actor}离场${meta?.reasonText ? `：${playerSafeText(meta.reasonText, directory)}` : ''}`;
    if (kind === 'ring_burst') return `${actor}通过【${action}】发动炸环`;
    if (kind === 'schedule_descriptor') return `${actor}通过【${action}】建立后续效果窗口`;
    if (kind === 'snapshot_restore') return `${target || actor}的战斗状态被【${action}】回溯`;
    if (kind === 'create' || kind === 'item_created') {
      const itemName = playerSafeText(event?.createdName || meta?.createdName || meta?.productId || event?.itemName || action || '物品', directory);
      const count = Math.max(1, number(event?.count ?? event?.quantity ?? meta?.count ?? meta?.quantity, 1));
      // 分发与当场吃（ML2）：做好当场用掉的、交给队友的，和收进自己背包的分开写。
      const toOther = target && target !== actor;
      return meta?.deliveredEat === true
        ? `${actor}制作${count}份【${itemName}】${toOther ? `递给${target}` : ''}`
        : `${actor}制作${count}份【${itemName}】${toOther ? `交给${target}收好` : '并收入库存'}`;
    }
    if (kind === 'item_delivery') {
      const names = (Array.isArray(event?.targetIds) ? event.targetIds : []).map(id => publicEntityName(directory, text(id), '')).filter(Boolean);
      return meta?.fromStock === true && names.length ? `${actor}把背包里的【${playerSafeText(action, directory)}】递给${names.join('、')}` : '';
    }
    if (kind === 'item_consume' || kind === 'item_used') {
      const itemName = playerSafeText(event?.itemName || meta?.itemName || action, directory);
      if (meta?.deliveredEat === true) return `${actor}当场用下【${itemName}】`;
      return `${actor}使用【${itemName}】${target && target !== actor ? `作用于${target}` : ''}`;
    }
    if (kind === 'pass' && text(event?.actionType).toUpperCase() === 'WITHDRAW') {
      const result = text(event?.result).toLowerCase();
      if (result === 'surrendered') return `${actor}认输，退出了战斗`;
      return result === 'withdrawn'
        ? `${actor}成功撤离战场`
        : result === 'partial'
          ? `${actor}未能完全撤离，并在追击中受伤`
          : `${actor}撤离失败并遭到追击`;
    }
    if (kind === 'lost_opportunity') {
      const reasonCode = text(event?.reasonCode || event?.ruleCode || meta?.reasonCode).toUpperCase();
      const reason = /UNCONSCIOUS/.test(reasonCode) || stateName(event) === '昏迷'
        ? '昏迷'
        : /INCAPACITATED|DEAD/.test(reasonCode)
          ? '失去战斗能力'
          : playerSafeText(meta?.reasonText, directory) || (stateName(event) ? `受【${playerSafeText(stateName(event), directory)}】影响` : '受当前状态影响');
      return `${actor}因${reason}失去本次行动机会`;
    }
    if (kind === 'action_cancelled' || kind === 'blocked_action') {
      const reasonCode = text(event?.reasonCode || event?.ruleCode || meta?.reasonCode).toUpperCase();
      if (/UNCONSCIOUS/.test(reasonCode) || stateName(event) === '昏迷') {
        return `${actor}因昏迷失去本回合行动机会`;
      }
      if (/INCAPACITATED|DEAD/.test(reasonCode)) {
        return `${actor}因失去战斗能力失去本回合行动机会`;
      }
      if (text(event?.ruleCode || meta?.reasonCode) === 'FUSION_PARTICIPATION_CONSUMED') {
        const fusionActionName = playerSafeText(meta?.fusionActionName || action || '融合技', directory);
        return `${actor}参与【${fusionActionName}】完成融合，本轮自然行动机会随之消耗`;
      }
      if (text(event?.ruleCode || meta?.reasonCode) === 'COUNTER_ACTION_CONSUMED_NATURAL_OPPORTUNITY') {
        const counterActionName = playerSafeText(meta?.counterActionName || action || '反击', directory);
        return `${actor}已将本轮出手机会提前用于【${counterActionName}】反击`;
      }
      if (text(event?.actionType) === 'opportunity_cancelled' && text(meta?.reasonText)) {
        return `${actor}因${playerSafeText(meta.reasonText, directory)}失去本次行动机会`;
      }
      return `${actor}的【${action}】${result === '已中止' || result === '已阻断' ? result : '未能执行'}`;
    }
    if (kind === 'effect_resolved') {
      const effectSummary = describeEffectResolved(event, actor, target || actor, action, directory);
      return effectSummary ? `${actor}通过【${action}】${effectSummary}` : '';
    }
    if (kind === 'round_summary') return `第${number(event?.round, 0)}回合完成`;
    // 维持来源结束（最后一个持续效果已移走或到期，之后不再收维持费）：原先走兜底句，写成「使出【X】，OBSERVED」（T26 第 1 批）。
    if (kind === 'sustain_source_closed') return `${actor}的【${action}】不再维持，之后不再收维持费用`;
    // 副作用资格窗口（观察类事实，不是一次出手）：原先写成「X使出【Y】，已记录」。
    if (kind === 'side_effect_window') return `${actor}的【${action}】进入副作用判定`;
    if (kind === 'battle_objective_resolved') {
      const winner = text(meta?.winner || event?.result);
      // 罢手、双方同时成立、上限平局、到上限判守方胜各写各的（T26 第 1 批）。
      const outcome = terminalOutcomeText({ ...meta, winner });
      if (outcome) return outcome;
      return winner === 'player' ? '我方达成战斗目标'
        : winner === 'enemy' ? '敌方达成战斗目标'
          : winner === 'draw' ? '双方未分胜负'
            : '战斗目标完成裁断';
    }
    /* 兜底句原本是"完成【X】结算，结果为成功"这种纯日志腔，
       而且对"让过行动"这类不存在失败的动作，"结果为成功"会让人以为它可能失败。
       成功时直接陈述动作本身，只有非成功结果才需要点出结果。 */
    const 指向 = target && target !== actor ? `对${target}` : '';
    return ['成功', '已完成', '已生效'].includes(result)
      ? `${actor}${指向}使出【${action}】`
      : `${actor}${指向}使出【${action}】，${result}`;
  }

  function buildFact(
    event = {},
    visibilityMode = 'PLAYER',
    directory = new Map(),
    actionReferences = new Map(),
  ) {
    const rawActorId = event?.actorId || event?.actorName;
    const actorEntry = entityEntry(directory, rawActorId);
    const actorId = publicEntityId(directory, rawActorId);
    const rawTargetIds = unique([
      ...(Array.isArray(event?.targetIds) ? event.targetIds : []),
      event?.targetId,
    ]);
    const targetIds = unique(
      rawTargetIds
        .map(value => publicEntityId(directory, value))
        .filter(Boolean),
    );
    const targetHostNames = unique(
      rawTargetIds
        .map(value => entityEntry(directory, value)?.hostName)
        .map(text)
        .filter(Boolean),
    );
    const actorName = publicEntityName(directory, rawActorId, event?.actorName);
    const targetName = publicEntityName(directory, event?.targetId || event?.targetName, event?.targetName);
    const persistentRemovedNames = persistentRemovalStateNames(event, directory);
    const movement = event?.ruleCode === 'PERSISTENT_STATE_TRANSFER' || event?.meta?.source === 'persistent_state_transfer'
      ? runtime.describeStateMovement(event) : null;
    const fact = {
      factId: text(event?.eventId),
      round: Math.max(0, number(event?.round, 0)),
      actionId: publicActionReference(event?.actionId, actionReferences, visibilityMode),
      sourceActionId: publicActionReference(event?.sourceActionId, actionReferences, visibilityMode),
      eventKind: text(event?.eventKind),
      factType: eventFactType(event),
      actorId,
      actorName,
      actorHostName: text(actorEntry?.hostName),
      actorSide: text(event?.actorSide),
      targetIds,
      targetHostNames,
      targetName,
      targetSide: text(event?.targetSide),
      actorControl: text(event?.actorControl),
      actionRole: text(event?.actionRole),
      actionName: playerSafeText(event?.actionName || event?.finalActionName, directory),
      resultState: resultLabel(event),
      resultCategory: structuredResultCategory(event),
      stateName: movement ? unique(movement.moves.map(move => playerStateName(move.stateName, directory))).join('、')
        : persistentRemovedNames === null ? playerStateName(stateName(event), directory) : persistentRemovedNames.join('、'),
      // 事实摘要是战报各处文字的来源（回合概览、交锋、因果链），小数统一按报告的数字格式。
      // 藏起来的佯装（feintConcealed）：它保留的那一招带着「（佯装蓄力）」的名字出手，玩家这边去掉。
      summary: formatTextNumbers(concealFeintName(summarizeEvent(event, directory), event)),
      // 机制事实（T26 第 2 批）：没有机制的事件为 null。
      mechanic: buildMechanic(event, directory),
      numericTokens: numericTokens(event, visibilityMode),
      castTimePoints: ['charge_start', 'charge_progress'].includes(text(event?.eventKind))
        ? Math.max(0, number(event?.meta?.remainingCastTime, 0))
        : null,
      remainingOpportunityCount: Number.isFinite(Number(event?.meta?.remainingOpportunityCount))
        ? Math.max(0, Number(event.meta.remainingOpportunityCount))
        : null,
      canonicalFactOwner: '',
      projectionRefs: [],
    };
    if (visibilityMode === 'DEVELOPER') {
      fact.parentNodeId = text(event?.parentNodeId);
      fact.reactionNodeId = text(event?.reactionNodeId);
      fact.developerDetail = {
        rawActorId: text(event?.actorId),
        rawTargetIds: unique([...(Array.isArray(event?.targetIds) ? event.targetIds : []), event?.targetId]),
        ruleCode: text(event?.ruleCode),
        result: text(event?.result),
        meta: cloneValue(event?.meta || {}),
      };
    }
    return fact;
  }

  function resolveRootActionId(event = {}, actionStarts = new Map()) {
    if (
      (passiveEventKinds.has(text(event?.eventKind)) && !isActionScopedOpportunityFact(event)) ||
      text(event?.actionRole) === 'STATE_TICK'
    ) return '';
    let actionId = text(event?.sourceActionId || event?.actionId);
    if (!actionId && text(event?.eventKind) === 'action_start') actionId = text(event?.actionId);
    // 蓄力释放的 action_start 自己（sourceActionId 指向前一回合的 charge_start）：从它自己的动作起算，见下面循环里的同一条。
    const ownChargeSource = actionStarts.get(text(event?.sourceActionId));
    if (text(event?.eventKind) === 'action_start' && text(event?.actionId) && text(ownChargeSource?.eventKind) === 'charge_start' &&
      number(event?.round, 0) !== number(ownChargeSource?.round, 0)) actionId = text(event.actionId);
    const visited = new Set();
    for (let depth = 0; actionId && depth < 16 && !visited.has(actionId); depth += 1) {
      visited.add(actionId);
      const start = actionStarts.get(actionId);
      const sourceActionId = text(start?.sourceActionId);
      if (!sourceActionId || !actionStarts.has(sourceActionId)) break;
      // 蓄力释放（拍板 6，T26 第 3 批）：后面回合放出来的那一招自成一次交锋，挂在实际释放的回合，不并回蓄力开始那一回合。
      const source = actionStarts.get(sourceActionId);
      if (text(start?.eventKind) === 'action_start' && text(source?.eventKind) === 'charge_start' &&
        number(start?.round, 0) !== number(source?.round, 0)) break;
      actionId = sourceActionId;
    }
    return actionId;
  }

  function isActionScopedOpportunityFact(event = {}) {
    const kind = text(event?.eventKind);
    if (!['lost_opportunity', 'action_cancelled', 'blocked_action'].includes(kind)) return false;
    return Boolean(
      text(event?.sourceActionId) ||
      text(event?.actionId) ||
      text(event?.parentNodeId) ||
      text(event?.opportunityId) ||
      text(event?.grantId) ||
      text(event?.meta?.opportunityId) ||
      text(event?.meta?.grantId),
    );
  }

  function factBelongsToDirectAction(fact = {}, actionId = '') {
    const directActionId = text(actionId);
    if (!directActionId) return false;
    return text(fact?.actionId) === directActionId ||
      text(fact?.sourceActionId) === directActionId;
  }

  function decisionActionName(decision = {}) {
    if (decision?.selected?.counterDeclineFallback === true) return '放弃反击';
    if (decision?.lostOpportunity?.reasonCode) return '失去行动';
    return text(decision?.selected?.selectedActionName || decision?.selected?.actionName || decision?.selected?.declaration?.actionKind);
  }

  function decisionCounterSourceActionId(decision = {}) {
    const explicit = text(
      decision?.sourceActionId ||
      decision?.selected?.declaration?.sourceActionId,
    );
    if (explicit) return explicit;
    const grantId = text(decision?.grantId || decision?.opportunityId);
    const actorId = text(decision?.actorId);
    if (!grantId.startsWith('counter:') || !actorId) return '';
    const actorMarker = `:${actorId}:`;
    const markerIndex = grantId.lastIndexOf(actorMarker);
    return markerIndex > 'counter:'.length
      ? grantId.slice('counter:'.length, markerIndex)
      : '';
  }

  function rawFactFor(fact = {}, sourceEventsByFactId = new Map()) {
    return sourceEventsByFactId.get(text(fact?.factId)) || fact;
  }

  function findDecisionAnchor(
    decision = {},
    exchanges = [],
    factsById = new Map(),
    directory = new Map(),
    claimedFactIds = new Set(),
    sourceEventsByFactId = new Map(),
  ) {
    const actorId = publicEntityId(directory, decision?.actorId);
    const actionName = playerSafeText(decisionActionName(decision), directory);
    const actionRole = text(decision?.actionRole || 'ACTIVE').toUpperCase();
    const actionKind = text(decision?.selected?.declaration?.actionKind).toUpperCase();
    const round = number(decision?.round, 0);
    const counterDecline = decision?.selected?.counterDeclineFallback === true;
    const counterSourceActionId = counterDecline ? decisionCounterSourceActionId(decision) : '';
    const decisionOpportunityId = text(
      decision?.opportunityId ||
      decision?.actionOpportunity?.opportunityId ||
      decision?.selected?.opportunityId ||
      decision?.selected?.declaration?.opportunityId,
    );
    const decisionGrantId = text(
      decision?.grantId ||
      decision?.actionOpportunity?.grantId ||
      decision?.selected?.grantId ||
      decision?.selected?.declaration?.grantId,
    );
    const preferredKinds = decision?.lostOpportunity?.reasonCode
      ? ['lost_opportunity', 'blocked_action', 'action_cancelled']
      : counterDecline
      ? ['counter_window', 'counter']
      : actionRole === 'COUNTER'
      ? ['action_start', 'counter', 'counter_window', 'blocked_action']
      : actionKind === 'DEFEND'
        ? ['action_start', 'defend', 'blocked_action']
        : actionKind === 'EVADE'
          ? ['action_start', 'dodge', 'blocked_action']
          // 蓄满按住不发（CHARGE_HELD）这一手是「让过」：运行时只写 charge_progress，没有 pass（T26 第 3b 批，原先落不了点）。
          : ['action_start', 'charge_start', 'pass', 'blocked_action', 'target_fail', ...(actionKind === 'PASS_OPPORTUNITY' ? ['charge_progress'] : [])];
    for (const eventKind of preferredKinds) {
      for (const exchange of exchanges) {
        // 落点按事实自己的回合认：原先蓄力释放（CHARGE_RELEASE）的 action_start 归在蓄力开始那一回合的交锋里，交锋回合比决策早，
        // 按交锋回合过滤时这一手的决策找不到落点（DECISION_ADJUDICATION_MISSING，决策数比投影多 1）。T26 第 3 批起跨回合释放自成交锋
        // （resolveRootActionId），交锋回合与事实回合一致；按事实回合认的写法保留（同回合的急放仍并在蓄力交锋里）。
        const exchangeRound = number(exchange?.round, 0);
        if (exchangeRound > round) continue;
        const anchor = exchange.factIds
          .map(factId => factsById.get(factId))
          .find(fact =>
            (() => {
              if (
                !fact ||
                (Number.isFinite(Number(fact.round)) ? number(fact.round, 0) : exchangeRound) !== round ||
                claimedFactIds.has(fact.factId) ||
                text(fact.eventKind) !== eventKind ||
                text(fact.actorId) !== actorId
              ) return false;
              const rawFact = rawFactFor(fact, sourceEventsByFactId);
              if (
                text(fact.actionRole || 'ACTIVE').toUpperCase() !== actionRole &&
                !(actionRole === 'COUNTER' && eventKind === 'counter_window')
              ) return false;
              const heldCharge = eventKind === 'charge_progress';
              if (heldCharge && text(rawFact?.ruleCode) !== 'CHARGE_HELD') return false;
              if (
                actionName &&
                !heldCharge &&
                text(fact.actionName) !== actionName &&
                !(actionRole === 'COUNTER' && eventKind === 'counter_window') &&
                !(decision?.lostOpportunity?.reasonCode && eventKind !== 'action_start')
              ) return false;
              const rawOpportunityId = text(rawFact?.opportunityId || rawFact?.meta?.opportunityId);
              const rawGrantId = text(rawFact?.grantId || rawFact?.meta?.grantId);
              // 按住蓄力的 charge_progress 不带行动机会与授予 id（运行时没写），只按回合、行动者、角色认。
              if (decisionOpportunityId && rawOpportunityId !== decisionOpportunityId && !(heldCharge && !rawOpportunityId)) return false;
              if (decisionGrantId && rawGrantId !== decisionGrantId && !(heldCharge && !rawGrantId)) return false;
              if (!counterDecline) return true;
              const rawSourceActionId = text(rawFact?.sourceActionId);
              if (counterSourceActionId && rawSourceActionId !== counterSourceActionId) return false;
              if (eventKind === 'counter_window') {
                return text(rawFact?.result).toLowerCase() === 'opened';
              }
              return !decisionGrantId || rawGrantId === decisionGrantId;
            })()
          );
        if (!anchor) continue;
        claimedFactIds.add(anchor.factId);
        return { exchange, anchor };
      }
    }
    return null;
  }




  /*
   * 预测/实际对账层（链路无关）
   *
   * 预测侧来自决策阶段的机械预演（BattlePreview 经 BattleDecision 投影进 draft.decisionAudit），
   * 实际侧来自 Runtime 写出的 ledger 事实。两者是各自独立实现的结算代码，中间还隔着随机数，
   * 因此"对不上"有三种性质完全不同的原因，必须分开表达：
   *   CONFIRMED   预测的效果有对应成功事实           → 战报可写成已发生
   *   MISSED      有对应的失败事实（未命中/被抵抗）   → 战报可写成明确没发生
   *   PREEMPTED   行动本身没执行（失机/被阻断）       → 战报可写成没来得及
   *   UNCONFIRMED 既无成功事实也无失败事实，查无此事  → 战报一个字都不能写
   * 前三种都是有据可依的结果；只有 UNCONFIRMED 是真问题，它同时也是
   * "预演与运行时两套结算代码分叉"的检出信号。
   */
  const reconciliationResourceNames = Object.freeze({
    sp: '魂力',
    men: '精神力',
    vit: '体力',
    hp: '生命',
  });
  const preemptionEventKinds = Object.freeze(['lost_opportunity', 'blocked_action', 'target_fail']);
  const controlDenialReasonPattern = /^(?:CONTROLLED|UNCONSCIOUS|INCAPACITATED|SUBDUED|DEAD|ABYSS_REPELLED)/i;
  /* 失能兑现的两种写法：运行时用 ruleCode 标注成因，用 stateName 标注结果，两者都要认。 */
  const incapacitationRulePattern = /^(?:TRAUMA_UNCONSCIOUS|NONLETHAL_INTENT_DISABLE|ABYSS_REPELLED)/i;
  const incapacitationStatePattern = /昏迷|失去战斗力|失能|退回深渊/;

  function rawMeta(event = {}) {
    return event && typeof event.meta === 'object' && event.meta ? event.meta : {};
  }

  function rawEventTargets(event = {}) {
    return unique([
      ...(Array.isArray(event?.targetIds) ? event.targetIds : []),
      event?.targetId,
    ]).map(text).filter(Boolean);
  }

  function rawEventHitsTarget(event = {}, targetId = '') {
    const wanted = text(targetId);
    if (!wanted) return true;
    const ids = rawEventTargets(event);
    if (ids.includes(wanted)) return true;
    return text(event?.targetName) === wanted;
  }

  function rawEventKindIs(event = {}, ...kinds) {
    return kinds.includes(text(event?.eventKind));
  }

  /* 已有明确效果身份时不能退化为同目标配对；包装事实可为其明确列出的子事实提供窗口。 */
  function matchesEffectInstance(event = {}, effectInstanceId = '') {
    const wanted = text(effectInstanceId);
    if (!wanted) return false;
    return text(rawMeta(event).effectInstanceId || event?.sourceEffectId) === wanted;
  }

  /* 只在同 ID 重复时比较载荷；排序对象键，不把缺值、非法数值或数组顺序抹成真零。 */
  function reconciliationFactSignature(value) {
    if (Array.isArray(value)) return `array:[${value.map(reconciliationFactSignature).join(',')}]`;
    if (value && typeof value === 'object') return `object:{${Object.keys(value).sort()
      .filter(key => value[key] !== undefined)
      .map(key => `${JSON.stringify(key)}:${reconciliationFactSignature(value[key])}`).join(',')}}`;
    return `${typeof value}:${typeof value === 'number' && !Number.isFinite(value) ? String(value) : JSON.stringify(value)}`;
  }

  function collectPredictedOutcomes(decision = {}) {
    const selected = decision?.selected || {};
    const predictions = [];
    const push = entry => {
      if (!entry) return;
      predictions.push({
        ...entry,
        sourceActionId: text(entry.sourceActionId || selected?.declaration?.actionId || decision?.executedActionId),
        predictionId: `prediction:${predictions.length + 1}:${entry.kind}`,
      });
    };

    (Array.isArray(selected?.predictedOutcomeEvidence) ? selected.predictedOutcomeEvidence : [])
      .forEach(evidence => {
        const kind = text(evidence?.outcomeKind).toUpperCase();
        const targetId = text(evidence?.targetId);
        if (!kind || !targetId) return;
        const delta = typeof evidence?.expectedDelta === 'number' ? evidence.expectedDelta : NaN;
        push({
          kind,
          source: 'PREDICTED_OUTCOME',
          targetId,
          effectInstanceId: text(evidence?.sourceEffectId),
          windowId: text(evidence?.windowId),
          sourceActionId: text(evidence?.predictionSourceActionId),
          predictionWindow: text(evidence?.predictionWindow),
          predictionStartRound: evidence?.predictionStartRound,
          predictionThroughRound: evidence?.predictionThroughRound,
          ...(Object.hasOwn(evidence?.evidence || {}, 'passiveConsumerEvidence') ? {
            passiveConsumerEvidence: cloneValue(evidence.evidence.passiveConsumerEvidence),
            passiveResource: evidence.evidence.resource,
            passiveActorId: evidence.predictionActorId,
            passiveIdentityValid: ['predictionSourceActionId', 'predictionActorId', 'sourceEffectId', 'windowId'].every(key =>
              typeof evidence[key] === 'string' && evidence[key].length > 0 && evidence[key] === evidence[key].trim()),
          } : {}),
          expected: {
            delta: Number.isFinite(delta) ? delta : null,
            stateName: text(evidence?.evidence?.stateName || evidence?.evidence?.state),
            duration: Number.isFinite(Number(evidence?.evidence?.duration))
              ? Number(evidence.evidence.duration)
              : null,
            hitProbability: typeof evidence?.hitProbability === 'number' && Number.isFinite(evidence.hitProbability) && evidence.hitProbability >= 0 && evidence.hitProbability <= 1
              ? evidence.hitProbability
              : null,
            ...(kind === 'STATE_SCHEDULED' || evidence?.predictionWindow === 'DELAYED_STATE_LANDING' ? {
              registrationRound: evidence?.evidence?.registrationRound,
              delay: evidence?.evidence?.delay,
              scheduledRound: evidence?.evidence?.scheduledRound,
              deferredStateName: evidence?.evidence?.deferredStateName,
            } : {}),
            basisView: text(evidence?.basisView || evidence?.evidence?.damageBasis?.basisView),
            remainingHp: typeof evidence?.evidence?.current === 'number' && Number.isFinite(evidence.evidence.current)
              ? evidence.evidence.current : null,
          },
        });
      });

    /* healthTrajectory 是唯一带 SCHEDULED_HP_DELTA（持续伤害/治疗）的预测源，
       predictedOutcomeEvidence 的白名单会把这类整条丢弃，所以必须单独收。 */
    (Array.isArray(decision?.healthTrajectory) ? decision.healthTrajectory : [])
      .filter(row => text(row?.outcomeKind).toUpperCase() === 'SCHEDULED_HP_DELTA')
      .forEach(row => {
        const targetId = text(row?.targetId);
        if (!targetId) return;
        push({
          kind: 'SCHEDULED_HP_DELTA',
          source: 'HEALTH_TRAJECTORY',
          targetId,
          effectInstanceId: text(row?.sourceEffectInstanceId),
          windowId: text(row?.windowId),
          expected: {
            healthDeltaPP: Number.isFinite(Number(row?.healthDeltaPP)) ? Number(row.healthDeltaPP) : null,
            tickIndex: Number.isFinite(Number(row?.tickIndex)) ? Number(row.tickIndex) : null,
            tickCount: Number.isFinite(Number(row?.tickCount)) ? Number(row.tickCount) : null,
          },
        });
      });

    (Array.isArray(decision?.resourceTimelineSummary?.payments)
      ? decision.resourceTimelineSummary.payments
      : []).forEach(payment => {
        const resource = text(payment?.resource);
        const amount = Number(payment?.amount);
        if (!resource || !Number.isFinite(amount) || amount <= 0) return;
        push({
          kind: 'PAYMENT',
          source: 'RESOURCE_TIMELINE',
          targetId: text(payment?.unitId),
          expected: { resource, amount },
        });
      });

    const terminal = decision?.goalProjection?.terminal || {};
    if (terminal?.terminal === true) {
      push({
        kind: 'TERMINAL',
        source: 'GOAL_PROJECTION',
        targetId: '',
        expected: { status: text(terminal?.status) },
      });
    }

    return predictions;
  }

  /*
   * 数值吻合度与效果确认是两件事，必须分开。
   *
   * "命中并造成 160 伤害"是可以写进正文的确认事实（status=CONFIRMED）；
   * "预测 327 实际 160"是必须暴露给开发者的链路偏差（aligned=false）。
   * 混在一起会导致：要么把偏差当正常放过，要么因为数值不准就不敢叙述已经发生的事。
   *
   * 实测发现运行时会在 rawDamage → incomingDamage → appliedDamage 之间做多级折减，
   * 其中防御倍率、护盾吸收、非致命意图钳制都会造成合理差异。这类差异要标注成因，
   * 而不是笼统算作"预测不准"。
   */
  const magnitudeTolerance = 0.25;

  function compareMagnitude(predicted = null, actual = {}, context = {}) {
    if (typeof predicted !== 'number' || !Number.isFinite(predicted)) return null;
    const expectedValue = Math.abs(predicted);
    const appliedValue = Math.abs(Number(actual?.appliedDamage) || 0);
    if (expectedValue <= 0 && appliedValue <= 0) return null;
    const denominator = Math.max(expectedValue, appliedValue, 1);
    const deviation = Math.abs(expectedValue - appliedValue) / denominator;
    const explanations = [];
    if (actual?.intentLethalPrevented === true) explanations.push('NONLETHAL_INTENT_CLAMP');
    if (Number(actual?.shieldAbsorb || 0) > 0) explanations.push('SHIELD_ABSORB');
    if (Number(actual?.defenseMultiplier ?? 1) < 1) explanations.push('DEFENSE_REDUCTION');

    /* 预演自洽性：伤害预测不可能超过目标当时的剩余生命，超过说明预演侧的生命裁剪没有生效。
       这条检查不依赖运行时结果，是对预演单独成立的硬约束——即使运行时数值恰好吻合，
       预测值本身越界也必须报出来。 */
    const remainingHp = typeof context?.targetRemainingHp === 'number' && Number.isFinite(context.targetRemainingHp) ? context.targetRemainingHp : null;
    const predictionRemainingHp = typeof context?.predictionRemainingHp === 'number' && Number.isFinite(context.predictionRemainingHp) ? context.predictionRemainingHp : null;
    const exceedsTargetHp = predictionRemainingHp !== null && predictionRemainingHp >= 0 && expectedValue > predictionRemainingHp + 1e-9;
    const comparable = context?.basisView === 'RUNTIME_ACTUAL' && context?.hitProbability === 1 && context?.effectIdentityMatched === true;

    /* 当前证据只有期望扣血，没有同阶段原始伤害预测，不能据其比值判断原始公式分叉。 */
    const rawValue = Math.abs(Number(actual?.rawDamage) || 0);

    return {
      predicted: Number(expectedValue.toFixed(2)),
      applied: Number(appliedValue.toFixed(2)),
      raw: Number(rawValue.toFixed(2)),
      incoming: Number((Number(actual?.incomingDamage) || 0).toFixed(2)),
      targetRemainingHp: remainingHp,
      predictionRemainingHp,
      comparisonBasis: comparable ? 'MATCHED_DETERMINISTIC_SETTLEMENT' : 'EXPECTATION_VS_SINGLE_OBSERVATION',
      comparable,
      deviation: Number(deviation.toFixed(4)),
      aligned: deviation <= magnitudeTolerance,
      /* 有成因的差异仍然算偏差，但可解释；无成因的偏差才是预演与运行时分叉的强信号。 */
      explanations,
      exceedsTargetHp,
      rawModelDiverged: null,
      /* 同预测视图越界仍报错；认知期望与单次实测的偏差只作观测，不当作确定性公式错误。 */
      unexplained: exceedsTargetHp ||
        (comparable && deviation > magnitudeTolerance && explanations.length === 0),
    };
  }

  // A passive owns a separate physical action. Bind its logical forecast to
  // that action only through the real parent's unique execution and the exact
  // application identity; names, effect ordinal alone and nearby events prove
  // nothing. Keep repeated before-hit occurrences in separate parent slots.
  function resolvePassivePrediction(prediction, context, declarationActionId, resolvedExecutionId) {
    const expected = prediction.passiveConsumerEvidence;
    const hash = root.__LWCS_BATTLE_PREVIEW__?.stableHash;
    const object = value => value && typeof value === 'object' && !Array.isArray(value);
    const ids = value => Array.isArray(value) && value.length > 0 && new Set(value).size === value.length && value.every(id => typeof id === 'string' && id.length > 0 && id === id.trim());
    const eventPhases = ['受击前', '受击后', '濒死时', '被控制时', '命中后'];
    const valid = body => {
      const identity = body?.applicationIdentity;
      if (!object(body) || !object(identity) || typeof hash !== 'function' ||
          !['STAGE', 'STRUCTURED'].includes(body.settlementKind) || !Number.isSafeInteger(body.currentRound) || body.currentRound < 0 ||
          !ids(body.targetIds) || !eventPhases.includes(body.triggerPhase)) return false;
      for (const key of ['actorId', 'skillId', 'effectIndex', 'effectPrototype', 'applicationKey', 'triggerEventId'])
        if (typeof body[key] !== 'string' || !body[key] || body[key] !== body[key].trim()) return false;
      for (const key of ['triggerSourceEffectId', 'triggerTargetId']) if (typeof body[key] !== 'string' || body[key] !== body[key].trim()) return false;
      if (['受击前', '濒死时', '被控制时'].includes(body.triggerPhase) && (!body.triggerSourceEffectId || !body.triggerTargetId)) return false;
      if (Object.hasOwn(body, 'triggerSegment') && (!['濒死时', '被控制时'].includes(body.triggerPhase) ||
          !Number.isSafeInteger(body.triggerSegment) || body.triggerSegment < 1)) return false;
      const keys = ['unitId', 'skillId', 'effectId', 'effectIndex', 'effectHash', 'phase', 'cycle', 'round', 'triggerEventId'];
      if (Object.keys(identity).length !== keys.length || keys.some(key => !Object.hasOwn(identity, key)) ||
          keys.filter(key => key !== 'round').some(key => typeof identity[key] !== 'string' || identity[key] !== identity[key].trim()) ||
          !identity.effectHash || !['', '每战', '每回合'].includes(identity.cycle) ||
          identity.unitId !== body.actorId || identity.skillId !== body.skillId || identity.effectIndex !== body.effectIndex || identity.phase !== body.triggerPhase ||
          identity.round !== (identity.cycle === '每回合' ? body.currentRound : 0) ||
          identity.triggerEventId !== (identity.cycle === '' ? body.triggerEventId : '') || body.applicationKey !== 'passive:' + hash(identity)) return false;
      return true;
    };
    if (!valid(expected) || prediction.passiveIdentityValid !== true || prediction.passiveActorId !== expected.actorId ||
        context.executionIdentityConflict || !resolvedExecutionId || expected.triggerEventId !== declarationActionId ||
        !expected.targetIds.includes(prediction.targetId)) return null;
    const logicalSource = 'passive-consumer:' + expected.applicationKey + (expected.triggerPhase === '受击前'
      ? ':before:' + expected.triggerSourceEffectId + ':' + expected.triggerTargetId
      : ['濒死时', '被控制时'].includes(expected.triggerPhase)
        ? ':special:' + expected.triggerSourceEffectId + ':' + expected.triggerTargetId + ':' + (expected.triggerSegment || 0) : '');
    if (prediction.sourceActionId !== logicalSource || !prediction.effectInstanceId?.startsWith(logicalSource + ':')) return null;
    const parent = context.ledgerEvents.find(event => rawEventKindIs(event, 'action_start') && event.actionId === resolvedExecutionId);
    if (!parent || rawMeta(parent).passiveIdentityInvalid === true || parent.round !== expected.currentRound ||
        parent.actorId !== context.passiveParentActorId || rawMeta(parent).decisionCandidateId !== context.passiveParentCandidateId) return null;
    const identity = { ...expected.applicationIdentity, ...(expected.applicationIdentity.triggerEventId ? { triggerEventId: resolvedExecutionId } : {}) };
    const actualExpected = { ...expected, applicationIdentity: identity, applicationKey: 'passive:' + hash(identity), triggerEventId: resolvedExecutionId,
      triggerSourceEffectId: expected.triggerSourceEffectId.startsWith(declarationActionId + ':')
        ? resolvedExecutionId + expected.triggerSourceEffectId.slice(declarationActionId.length) : expected.triggerSourceEffectId };
    const bodyKeys = ['actorId', 'skillId', 'effectIndex', 'effectPrototype', 'triggerPhase', 'currentRound', 'applicationKey',
      'applicationIdentity', 'triggerEventId', 'triggerSourceEffectId', 'triggerTargetId', 'triggerSegment', 'settlementKind', 'targetIds'];
    const matchesBody = body => object(body) && bodyKeys.every(key => reconciliationFactSignature(body[key]) === reconciliationFactSignature(actualExpected[key]));
    const matchesOccurrence = event => matchesBody(rawMeta(event).passiveConsumerEvidence);
    const ownActionId = 'passive-consumer:' + actualExpected.applicationKey;
    let ownEffectId = expected.settlementKind === 'STAGE' ? expected.effectIndex :
      prediction.effectInstanceId?.startsWith(prediction.sourceActionId + ':')
        ? ownActionId + prediction.effectInstanceId.slice(prediction.sourceActionId.length) : '';
    let ownWindowId = prediction.windowId;
    const suffix = prediction.effectInstanceId.slice(prediction.sourceActionId.length);
    if (expected.settlementKind === 'STRUCTURED' && suffix.includes(':conditional:')) {
      // Preview labels the conditional plan; Native's accepted child identity
      // uses its original effect ordinal plus that same mode/branch/child tuple.
      const child = suffix.match(/^:effect:0:conditional:(replace|append):(0|[1-9]\d*):(0|[1-9]\d*)$/);
      if (!child || !Number.isSafeInteger(Number(child[2])) || !Number.isSafeInteger(Number(child[3])) ||
          prediction.windowId !== `round:${expected.currentRound}:effect:0`) return null;
      const effectIndex = `0:${child[1]}:${child[2]}:${child[3]}`;
      ownEffectId = `${ownActionId}:effect:${effectIndex}`;
      ownWindowId = `round:${expected.currentRound}:effect:${effectIndex}`;
    }
    if (!ownEffectId) return null;
    const pool = context.passiveScopedEvents || [];
    if ((context.scopedConflictingEvents || []).some(matchesOccurrence)) return null;
    const occurrence = pool.filter(matchesOccurrence);
    if (!occurrence.length || occurrence.some(event => !valid(rawMeta(event).passiveConsumerEvidence) || rawMeta(event).passiveIdentityInvalid === true ||
        event.round !== expected.currentRound || event.actorId !== expected.actorId || event.actionRole !== 'STATE_TICK' ||
        expected.settlementKind === 'STAGE' && (typeof event.duration !== 'number' || !Number.isFinite(event.duration) ||
          typeof rawMeta(event).duration !== 'number' || event.duration !== rawMeta(event).duration) ||
        ['actorId', 'actionId', 'sourceActionId', 'sourceEffectId'].some(key => event[key] !== undefined &&
          (typeof event[key] !== 'string' || event[key] !== event[key].trim())) ||
        (event.sourceActionId || event.actionId) !== ownActionId || event.actionId && event.actionId !== ownActionId ||
        Object.hasOwn(rawMeta(event), 'windowId') && (typeof rawMeta(event).windowId !== 'string' || rawMeta(event).windowId !== rawMeta(event).windowId.trim()) ||
        rawMeta(event).sourceActionId && rawMeta(event).sourceActionId !== ownActionId ||
        rawMeta(event).effectInstanceId && event.sourceEffectId && rawMeta(event).effectInstanceId !== event.sourceEffectId)) return null;
    const relevant = occurrence.filter(event => !prediction.passiveResource || rawMeta(event).resource === prediction.passiveResource);
    if (!relevant.length) return null;
    return { prediction: { ...prediction, sourceActionId: ownActionId, effectInstanceId: ownEffectId, windowId: ownWindowId }, events: relevant };
  }

  function judgePrediction(prediction = {}, events = [], context = {}) {
    const kind = text(prediction?.kind).toUpperCase();
    const targetId = text(prediction?.targetId);
    const effectInstanceId = text(prediction?.effectInstanceId);
    const expected = prediction?.expected || {};
    const sourceActionId = text(prediction?.sourceActionId);
    const windowId = text(prediction?.windowId);
    const directory = context?.directory instanceof Map ? context.directory : new Map();
    const eventHitsTarget = event =>
      rawEventHitsTarget(event, targetId) ||
      sameEntityReference(
        directory,
        event?.targetId,
        event?.targetName,
        targetId,
        targetId,
      );
    let conflictPool = context.scopedConflictingEvents || [];
    let conflictMatches = event => matchesPredictionIdentity(event);
    const verdict = (status, factIds = [], actual = null, searched = [], magnitude = null) => {
      const conflicts = conflictPool.filter(event =>
        rawEventKindIs(event, ...searched) && conflictMatches(event));
      return {
        status: conflicts.length ? 'UNCONFIRMED' : status,
        factIds: unique((conflicts.length ? conflicts.map(event => event.eventId) : factIds).map(text).filter(Boolean)),
        actual: conflicts.length ? null : actual,
        searchedEventKinds: searched,
        magnitude: conflicts.length ? null : magnitude,
        ...(conflicts.length ? { matchDiagnostic: { likelyCause: 'CONFLICTING_EVENT_ID' } } : {}),
      };
    };
    const matchesPredictionIdentity = event => {
      if (!eventHitsTarget(event)) return false;
      if (sourceActionId && text(event?.sourceActionId || event?.actionId) !== sourceActionId) return false;
      const directInstanceId = text(rawMeta(event).effectInstanceId);
      if (effectInstanceId && directInstanceId && directInstanceId !== effectInstanceId) return false;
      const recordedWindow = text(rawMeta(event).windowId || event?.windowId);
      if (windowId && recordedWindow && recordedWindow !== windowId) return false;
      if ((!effectInstanceId || matchesEffectInstance(event, effectInstanceId)) && (!windowId || recordedWindow === windowId)) return true;
      const wrappers = events.filter(parent =>
        Array.isArray(rawMeta(parent).childEventIds) &&
        rawMeta(parent).childEventIds.map(text).includes(text(event?.eventId)) &&
        (!sourceActionId || text(parent?.sourceActionId || parent?.actionId) === sourceActionId) &&
        (!effectInstanceId || matchesEffectInstance(parent, effectInstanceId))
      );
      if (effectInstanceId && !matchesEffectInstance(event, effectInstanceId) && !wrappers.length) return false;
      if (windowId && !recordedWindow &&
          (!wrappers.length || wrappers.some(parent => text(rawMeta(parent).windowId || parent?.windowId) !== windowId))) return false;
      return true;
    };
    const scoped = kinds => events.filter(event => rawEventKindIs(event, ...kinds) && matchesPredictionIdentity(event));
    const preempted = searched => {
      if (context?.preemptionEvent) {
        return verdict('PREEMPTED', [context.preemptionEvent.eventId], {
          reasonCode: text(rawMeta(context.preemptionEvent).reasonCode || context.preemptionEvent?.ruleCode),
        }, searched);
      }
      /* UNCONFIRMED 有两种成因，症状完全相同但归属完全不同：
         (a) 引擎压根没产生这类事实 —— 预演与运行时分叉
         (b) 产生了但没匹配上（如 targetId 归一化不一致）—— 对账自身的匹配缺陷
         不区分的话，我的匹配 bug 会伪装成引擎 bug，反之亦然。 */
      const kindPresent = events.some(event => rawEventKindIs(event, ...searched));
      const kindPresentForOtherTarget = events.some(event =>
        rawEventKindIs(event, ...searched) && !eventHitsTarget(event)
      );
      const result = verdict('UNCONFIRMED', [], null, searched);
      result.matchDiagnostic ||= {
        searchedKindPresent: kindPresent,
        sameKindHitOtherTarget: kindPresentForOtherTarget,
        expectedTargetId: targetId,
        expectedEffectInstanceId: effectInstanceId,
        /* 同类事实存在却没落到预期目标上 —— 优先怀疑匹配键，而不是引擎。 */
        likelyCause: !kindPresent
          ? 'ENGINE_PRODUCED_NO_SUCH_FACT'
          : kindPresentForOtherTarget
            ? 'TARGET_MATCH_FAILED'
            : 'FACT_PRESENT_BUT_UNMATCHED',
      };
      return result;
    };

    if (kind === 'STATE_SCHEDULED' || kind === 'STATE_CHANGED' && prediction?.predictionWindow === 'DELAYED_STATE_LANDING') {
      const landing = kind === 'STATE_CHANGED', searched = ['state_apply', 'state_replace', 'effect_resolved'];
      const registrationRound = expected.registrationRound, delay = expected.delay, scheduledRound = expected.scheduledRound;
      const dueRound = scheduledRound - 1;
      const wantedState = landing ? text(expected.stateName) : text(expected.deferredStateName);
      const unknown = reason => ({ ...verdict('UNCONFIRMED', [], null, searched),
        matchDiagnostic: { likelyCause: reason } });
      if (context.executionIdentityConflict || !sourceActionId || !effectInstanceId || !windowId || !wantedState ||
          !Number.isSafeInteger(registrationRound) || registrationRound < 1 || !Number.isSafeInteger(delay) || delay < 1 ||
          !Number.isSafeInteger(scheduledRound) || scheduledRound !== registrationRound + delay ||
          prediction.predictionStartRound !== (landing ? dueRound : registrationRound) ||
          prediction.predictionThroughRound !== prediction.predictionStartRound ||
          prediction.predictionWindow !== (landing ? 'DELAYED_STATE_LANDING' : 'DECLARATION_EXECUTION')) return unknown('DELAYED_WINDOW_IDENTITY_MISSING');
      const pool = landing ? context.ledgerEvents || events : events;
      const matchesSource = event => typeof event.eventId === 'string' && !!event.eventId && eventHitsTarget(event) &&
        text(event.sourceActionId || event.actionId) === sourceActionId && matchesEffectInstance(event, effectInstanceId) &&
        ['eventId', 'targetId', 'sourceActionId', 'actionId', 'sourceEffectId'].every(key => event[key] === undefined ||
          typeof event[key] === 'string' && event[key] === event[key].trim());
      conflictPool = landing ? context.conflictingEvents || [] : context.scopedConflictingEvents || [];
      conflictMatches = event => matchesSource(event) && (event.round === registrationRound || landing && event.round === dueRound);
      const registrationPool = landing && Object.hasOwn(prediction, 'passiveConsumerEvidence') ? events : pool;
      const registrations = registrationPool.filter(event => rawEventKindIs(event, 'state_apply', 'state_replace') && matchesSource(event) &&
        event.round === registrationRound && rawMeta(event).source === 'structured_runtime' &&
        rawMeta(event).stateName === '延迟登记' && rawMeta(event).deferredStateName === wantedState &&
        rawMeta(event).scheduledRound === scheduledRound && rawMeta(event).duration === delay && event.duration === delay &&
        Number.isSafeInteger(event.sequence) && event.sequence > 0 &&
        text(rawMeta(event).windowId || event.windowId) === windowId);
      if (registrations.length !== 1) return unknown('DELAYED_REGISTRATION_IDENTITY_MISSING');
      const registration = registrations[0];
      const registered = ['applied', 'replaced'].includes(registration.result);
      const rejected = ['resisted', 'immune', 'evaded', 'no_effect'].includes(registration.result);
      if (!registered && !rejected) return unknown('DELAYED_REGISTRATION_RESULT_UNVERIFIED');
      if (!landing) return verdict(registered ? 'CONFIRMED' : 'MISSED', [registration.eventId], {
        stateName: '延迟登记', deferredStateName: wantedState, duration: delay, scheduledRound,
      }, searched);
      if (rejected) return verdict('MISSED', [registration.eventId], { result: registration.result, stateName: wantedState }, searched);
      const due = pool.filter(event => matchesSource(event) && event.round === dueRound &&
        event.actionType === 'DELAYED_EFFECT' && event.actionRole === 'STATE_TICK' &&
        rawMeta(event).source === 'delayed_effect_settlement' && rawMeta(event).registrationEventId === registration.eventId &&
        Number.isSafeInteger(event.sequence) && Number.isSafeInteger(registration.sequence) && event.sequence > registration.sequence);
      const applied = due.filter(event => rawEventKindIs(event, 'state_apply', 'state_replace') &&
        rawMeta(event).stateName === wantedState && typeof event.duration === 'number' && Number.isFinite(event.duration) && event.duration > 0 &&
        ['applied', 'replaced'].includes(event.result));
      const noEffect = due.filter(event => rawEventKindIs(event, 'effect_resolved') && event.result === 'no_effect' &&
        rawMeta(event).wrapperOnly === true && Array.isArray(rawMeta(event).childEventIds) && rawMeta(event).childEventIds.length === 0);
      if (applied.length === 1 && !noEffect.length) return verdict('CONFIRMED', [applied[0].eventId], {
        stateName: wantedState, duration: applied[0].duration,
      }, searched);
      if (!applied.length && noEffect.length === 1) return verdict('MISSED', [noEffect[0].eventId], {
        stateName: wantedState, result: 'no_effect',
      }, searched);
      return unknown(applied.length || noEffect.length ? 'CONFLICTING_DELAYED_OUTCOMES' : 'DELAYED_LANDING_NOT_OBSERVED');
    }

    if (kind === 'SCHEDULED_HP_DELTA') {
      /* 回合事实可在交锋外，但必须属于这项预测明确声明的来源和有限周期窗口。 */
      const searched = ['state_tick', 'state_apply', 'state_replace'];
      const startRound = prediction?.predictionStartRound;
      const throughRound = prediction?.predictionThroughRound;
      if (context?.executionIdentityConflict || prediction?.predictionWindow !== 'STATE_TICK_HORIZON' || !sourceActionId || !effectInstanceId ||
          !Number.isSafeInteger(startRound) || startRound <= 0 || !Number.isSafeInteger(throughRound) || throughRound < startRound) {
        const missing = verdict('UNCONFIRMED', [], null, searched);
        missing.matchDiagnostic = { likelyCause: 'PERIODIC_WINDOW_IDENTITY_MISSING' };
        return missing;
      }
      const pool = Array.isArray(context?.ledgerEvents) && context.ledgerEvents.length
        ? context.ledgerEvents
        : Array.isArray(context?.deferredEvents) && context.deferredEvents.length
          ? context.deferredEvents
          : events;
      const executionActionId = text(context?.executedActionId || sourceActionId);
      const runtimeEffectId = effectInstanceId.startsWith(`${sourceActionId}:`) && effectInstanceId.endsWith(':scheduled-dot')
        ? executionActionId + effectInstanceId.slice(sourceActionId.length, -':scheduled-dot'.length)
        : effectInstanceId;
      conflictPool = context.conflictingEvents || [];
      conflictMatches = event => text(event?.sourceActionId || event?.actionId) === executionActionId &&
        matchesEffectInstance(event, runtimeEffectId) &&
        eventHitsTarget(event) &&
        Number.isSafeInteger(event?.round) && event.round >= startRound && event.round <= throughRound;
      const ticks = pool.filter(event =>
        rawEventKindIs(event, 'state_tick') && eventHitsTarget(event) &&
        text(event?.sourceActionId || event?.actionId) === executionActionId &&
        matchesEffectInstance(event, runtimeEffectId) &&
        Number.isSafeInteger(event?.round) && event.round >= startRound && event.round <= throughRound
      );
      const applications = pool.filter(event =>
        rawEventKindIs(event, 'state_apply', 'state_replace') && conflictMatches(event) &&
        ['applied', 'replaced'].includes(text(event?.result)));
      const applicationIdsOf = event => unique([text(event?.applicationId), text(rawMeta(event).applicationId)].filter(Boolean));
      const knownApplicationIds = unique(applications.flatMap(applicationIdsOf));
      const invalidApplications = applications.filter(event => applicationIdsOf(event).length !== 1);
      const invalidApplicationTicks = ticks.filter(event => {
        const ids = applicationIdsOf(event);
        return ids.length > 1 || applications.length && (ids.length !== 1 || ids[0] !== knownApplicationIds[0]);
      });
      if (knownApplicationIds.length > 1 || invalidApplications.length || invalidApplicationTicks.length) {
        const unknown = verdict('UNCONFIRMED', [...invalidApplications, ...invalidApplicationTicks,
          ...(knownApplicationIds.length > 1 ? applications : [])].map(event => event.eventId), null, searched);
        unknown.matchDiagnostic ||= { likelyCause: 'PERIODIC_APPLICATION_UNVERIFIED' };
        return unknown;
      }
      const healing = Number(expected?.delta) > 0 || Number(expected?.healthDeltaPP) > 0;
      const invalidTicks = ticks.filter(event => {
        const meta = rawMeta(event);
        const amounts = [event?.appliedDamage, meta.appliedDamage, meta.damage, meta.delta].filter(value => value !== undefined);
        return meta.deltaInvalid === true || !amounts.length || amounts.some(value =>
          typeof value !== 'number' || !Number.isFinite(value));
      });
      if (invalidTicks.length) {
        const unknown = verdict('UNCONFIRMED', invalidTicks.map(event => event.eventId), null, searched);
        unknown.matchDiagnostic ||= { likelyCause: 'PERIODIC_AMOUNT_UNVERIFIED' };
        return unknown;
      }
      const landed = ticks.filter(event => {
        const tickDamage = number(event?.appliedDamage ?? rawMeta(event).appliedDamage ?? rawMeta(event).damage, 0);
        const tickDelta = number(rawMeta(event).delta, 0);
        const recordedZero = tickDamage === 0 && rawMeta(event).delta === 0;
        return recordedZero || (healing ? tickDelta > 0 : tickDamage > 0 || tickDelta < 0);
      });
      if (landed.length) {
        return verdict('CONFIRMED', landed.map(event => event.eventId), {
          ticks: landed.length,
          appliedDamage: landed.reduce(
            (sum, event) => sum + number(event?.appliedDamage ?? rawMeta(event).appliedDamage ??
              rawMeta(event).damage ?? Math.max(0, -rawMeta(event).delta), 0), 0,
          ),
        }, searched);
      }
      const rejectedApplications = pool.filter(event =>
        rawEventKindIs(event, 'state_apply') &&
        eventHitsTarget(event) &&
        matchesEffectInstance(event, runtimeEffectId) && text(event?.sourceActionId || event?.actionId) === executionActionId &&
        Number.isSafeInteger(event?.round) && event.round >= startRound && event.round <= throughRound &&
        ['resisted', 'immune', 'evaded', 'no_effect'].includes(text(event?.result))
      );
      if (rejectedApplications.length) {
        return verdict('MISSED', rejectedApplications.map(event => event.eventId), {
          result: text(rejectedApplications[0]?.result),
        }, ['state_apply', ...searched]);
      }
      const terminalEvent = pool.find(event =>
        rawEventKindIs(event, 'battle_objective_resolved') &&
        Number.isSafeInteger(event?.round) && event.round >= startRound && event.round <= throughRound &&
        number(event?.sequence, 0) >= number(context?.exchangeMaxSequence, 0)
      );
      if (terminalEvent) {
        return verdict(
          'PREEMPTED',
          [terminalEvent.eventId],
          {
            reasonCode: text(rawMeta(terminalEvent).reasonCode || terminalEvent?.ruleCode || rawMeta(terminalEvent).status),
          },
          searched,
        );
      }
      return preempted(searched);
    }

    if (kind === 'HP_DELTA') {
      const searched = ['hit_result', 'resource_change'];
      const isHealing = Number(expected?.delta) > 0 || Number(expected?.healthDeltaPP) > 0;
      if (isHealing) {
        const heals = scoped(['resource_change']).filter(event =>
          Number(rawMeta(event).delta || 0) > 0
        );
        if (heals.length) {
          return verdict('CONFIRMED', heals.map(event => event.eventId), {
            delta: heals.reduce((sum, event) => sum + Number(rawMeta(event).delta || 0), 0),
          }, searched);
        }
        return preempted(searched);
      }
      const hits = scoped(['hit_result']);
      /* 一次伤害效果按 segments 拆成多条 hit_result，必须聚合求和后再比，不能逐条比。 */
      const landed = hits.filter(event => Number(rawMeta(event).appliedDamage || 0) > 0);
      if (landed.length) {
        const sumOf = key => landed.reduce((sum, event) => sum + Number(rawMeta(event)[key] || 0), 0);
        const actual = {
          appliedDamage: sumOf('appliedDamage'),
          rawDamage: sumOf('rawDamage'),
          incomingDamage: sumOf('incomingDamage'),
          shieldAbsorb: sumOf('shieldAbsorb'),
          segments: landed.length,
          defenseMultiplier: Number(rawMeta(landed[0]).defenseMultiplier ?? 1),
          intentLethalPrevented: landed.some(event => rawMeta(event).intentLethalPrevented === true),
        };
        return verdict(
          'CONFIRMED',
          landed.map(event => event.eventId),
          actual,
          searched,
          compareMagnitude(expected?.delta, actual, {
            targetRemainingHp: context?.remainingHpOf ? context.remainingHpOf(targetId) : null,
            predictionRemainingHp: expected.remainingHp,
            basisView: expected.basisView,
            hitProbability: expected.hitProbability,
            effectIdentityMatched: landed.every(event => matchesEffectInstance(event, effectInstanceId)),
          }),
        );
      }
      const failed = hits.filter(event => ['miss', 'no_effect'].includes(text(event?.result)));
      if (failed.length) {
        return verdict('MISSED', failed.map(event => event.eventId), {
          primaryOutcome: text(failed[0]?.primaryOutcome),
        }, searched);
      }
      return preempted(searched);
    }

    if (kind === 'SHIELD_DELTA') {
      const searched = ['shield_create', 'shield_break', 'hit_result'];
      const gaining = Number(expected?.delta) > 0;
      if (gaining) {
        const created = scoped(['shield_create']);
        if (created.length) {
          return verdict('CONFIRMED', created.map(event => event.eventId), {
            amount: created.reduce((sum, event) => sum + Number(event?.amount ?? rawMeta(event).amount ?? 0), 0),
          }, searched);
        }
        return preempted(searched);
      }
      conflictMatches = event => rawEventKindIs(event, 'hit_result')
        ? eventHitsTarget(event) : matchesPredictionIdentity(event);
      const absorbed = events.filter(event =>
        rawEventKindIs(event, 'hit_result') &&
        eventHitsTarget(event) &&
        Number(rawMeta(event).shieldAbsorb || 0) > 0
      );
      const broken = scoped(['shield_break']);
      if (absorbed.length || broken.length) {
        return verdict('CONFIRMED', [...absorbed, ...broken].map(event => event.eventId), {
          shieldAbsorb: absorbed.reduce((sum, event) => sum + Number(rawMeta(event).shieldAbsorb || 0), 0),
        }, searched);
      }
      return preempted(searched);
    }

    if (kind === 'STATE_CHANGED') {
      const searched = ['state_apply', 'state_replace', 'state_remove'];
      const applies = scoped(['state_apply', 'state_replace', 'state_remove']).filter(event => {
        const wanted = text(expected?.stateName);
        if (!wanted) return true;
        return text(rawMeta(event).stateName) === wanted;
      });
      const realized = applies.filter(event =>
        ['applied', 'replaced', 'removed'].includes(text(event?.result))
      );
      const rejected = applies.filter(event =>
        ['resisted', 'immune', 'evaded', 'no_effect'].includes(text(event?.result))
      );
      if (realized.length && rejected.length) {
        const conflict = verdict('UNCONFIRMED', [...realized, ...rejected].map(event => event.eventId), null, searched);
        conflict.matchDiagnostic ||= { likelyCause: 'CONFLICTING_OUTCOME_FACTS' };
        return conflict;
      }
      if (realized.length) {
        return verdict('CONFIRMED', realized.map(event => event.eventId), {
          stateName: text(rawMeta(realized[0]).stateName),
          duration: Number(rawMeta(realized[0]).duration || 0),
        }, searched);
      }
      if (rejected.length) {
        return verdict('MISSED', rejected.map(event => event.eventId), {
          result: text(rejected[0]?.result),
          stateName: text(rawMeta(rejected[0]).stateName),
        }, searched);
      }
      return preempted(searched);
    }

    if (kind === 'ACTION_CANCELLED') {
      const searched = ['charge_interrupt', 'blocked_action', 'lost_opportunity', 'state_apply'];
      conflictMatches = event => eventHitsTarget(event) ||
        sameEntityReference(directory, event?.actorId, event?.actorName, targetId, targetId);
      /* 取消的是"对方的下一个行动机会"，兑现事实可能落在本次行动之后，
         所以这里接受同一动作树内任何一条取消类事实。 */
      const cancels = events.filter(event =>
        (rawEventKindIs(event, 'charge_interrupt') && eventHitsTarget(event)) ||
        (rawEventKindIs(event, 'blocked_action', 'lost_opportunity') &&
          (eventHitsTarget(event) ||
            sameEntityReference(directory, event?.actorId, event?.actorName, targetId, targetId)) &&
          controlDenialReasonPattern.test(text(rawMeta(event).reasonCode || event?.ruleCode))) ||
        /* 失能类 state_apply（非致命意图致残、创伤昏迷）就是预演侧 ACTION_CANCELLED 的兑现事实：
           目标被打成失去战斗力/昏迷，后续行动自然取消，运行时不会再单独写一条取消事件。 */
        (rawEventKindIs(event, 'state_apply') &&
          eventHitsTarget(event) &&
          text(event?.result) === 'applied' &&
          (incapacitationRulePattern.test(text(event?.ruleCode)) ||
            incapacitationStatePattern.test(text(rawMeta(event).stateName))))
      );
      if (cancels.length) {
        /* 不能把 ruleCode 放进对账结果：它是内部规则码，随 DTO 会漏进 PLAYER 模式
           （已被 PLAYER_INTERNAL_RESULT_LEAK 门禁抓到）。
           要追具体成因走 actualFactIds 回溯事实即可。 */
        return verdict('CONFIRMED', cancels.map(event => event.eventId), {
          eventKind: text(cancels[0]?.eventKind),
        }, searched);
      }
      /* 控制没能施加成功 → 取消自然不会发生，这是有据可依的否定而不是查无此事。 */
      const controlRejected = events.filter(event =>
        rawEventKindIs(event, 'state_apply') &&
        eventHitsTarget(event) &&
        ['resisted', 'immune', 'evaded'].includes(text(event?.result))
      );
      if (controlRejected.length) {
        return verdict('MISSED', controlRejected.map(event => event.eventId), {
          result: text(controlRejected[0]?.result),
        }, searched);
      }
      return preempted(searched);
    }

    if (kind === 'SUMMON_WINDOW') {
      const searched = ['summon_create'];
      const created = scoped(['summon_create']);
      if (created.length) {
        return verdict('CONFIRMED', created.map(event => event.eventId), {
          summonName: text(rawMeta(created[0]).summonName),
        }, searched);
      }
      return preempted(searched);
    }

    if (kind === 'RESOURCE_OPTION_CHANGED') {
      const searched = ['resource_change'];
      /* action_cost 是 auditOnly 审计事件，真正扣减在同 actionId 的 resource_change(PAY)，
         这里必须排除它，否则资源变化被双计。 */
      const changes = scoped(['resource_change'])
        .filter(event => rawMeta(event).auditOnly !== true);
      if (changes.length) {
        return verdict('CONFIRMED', changes.map(event => event.eventId), {
          resource: text(rawMeta(changes[0]).resource),
          delta: Number(rawMeta(changes[0]).delta || 0),
        }, searched);
      }
      return preempted(searched);
    }

    if (kind === 'PAYMENT') {
      const searched = ['resource_change'];
      const ledgerEvents = Array.isArray(context?.ledgerEvents) ? context.ledgerEvents : events;
      const paymentActionIds = new Set();
      if (context?.paymentActionIdsByActor instanceof Map) {
        for (const [actorRef, actionIds] of context.paymentActionIdsByActor.entries()) {
          if (
            actorRef !== targetId &&
            !sameEntityReference(
              directory,
              actorRef,
              actorRef,
              targetId,
              targetId,
            )
          ) {
            continue;
          }
          for (const actionId of actionIds || []) {
            if (text(actionId)) paymentActionIds.add(text(actionId));
          }
        }
      }
      const anchored = paymentActionIds.size > 0;
      conflictPool = anchored ? context.conflictingEvents || [] : context.scopedConflictingEvents || [];
      const claimedPaymentEventIds =
        context?.claimedPaymentEventIds instanceof Set
          ? context.claimedPaymentEventIds
          : new Set();
      const costs = (anchored ? ledgerEvents : events).filter(event =>
        rawEventKindIs(event, 'resource_change') &&
        text(event?.operation || rawMeta(event).operation).toUpperCase() === 'PAY' &&
        eventHitsTarget(event) &&
        (!sourceActionId || text(event?.sourceActionId || event?.actionId) === sourceActionId) &&
        (!anchored ||
          [event?.actionId, event?.sourceActionId]
            .map(text)
            .some(actionId => paymentActionIds.has(actionId))) &&
        !claimedPaymentEventIds.has(text(event?.eventId)) &&
        (resourceName(event) === text(expected?.resource) ||
          text(reconciliationResourceNames[text(rawMeta(event).resourceKey)]) === text(expected?.resource)) &&
        Math.abs(
          Math.abs(number(rawMeta(event).amount ?? rawMeta(event).delta ?? event?.delta, 0)) -
          number(expected?.amount, 0),
        ) <= 1e-9
      ).sort((left, right) =>
        number(left?.sequence, 0) - number(right?.sequence, 0) ||
        text(left?.eventId).localeCompare(text(right?.eventId))
      );
      if (costs.length) {
        const cost = costs[0];
        const eventId = text(cost?.eventId);
        if (eventId) claimedPaymentEventIds.add(eventId);
        return verdict('CONFIRMED', [eventId], {
          resource: resourceName(cost),
          amount: Math.abs(
            number(
              rawMeta(cost).amount ?? rawMeta(cost).delta ?? cost?.delta,
              0,
            ),
          ),
        }, searched);
      }
      if (!anchored) return verdict('UNVERIFIABLE', [], null, searched);
      return context?.actionExecuted
        ? verdict('UNCONFIRMED', [], null, searched)
        : preempted(searched);
    }

    if (kind === 'TERMINAL') {
      const searched = ['battle_objective_resolved'];
      conflictMatches = () => true;
      const resolved = events.filter(event => rawEventKindIs(event, 'battle_objective_resolved'));
      if (!resolved.length) return verdict('UNCONFIRMED', [], null, searched);
      const actualStatus = text(rawMeta(resolved[0]).status);
      return text(expected?.status) && actualStatus && actualStatus !== text(expected.status)
        ? verdict('MISSED', resolved.map(event => event.eventId), { status: actualStatus }, searched)
        : verdict('CONFIRMED', resolved.map(event => event.eventId), { status: actualStatus }, searched);
    }

    if (kind === 'IRREVERSIBLE_ASSET_LOST') {
      /* 炸环、消耗品这类不可逆操作是最不该漏对账的——一旦预演说消耗了而实际没有
         （或反过来），玩家的资产账就对不上，且无法回滚。 */
      const searched = ['item_consume', 'ring_burst', 'create'];
      conflictMatches = event => rawEventKindIs(event, 'item_consume', 'ring_burst') ||
        matchesEffectInstance(event, effectInstanceId);
      const consumed = events.filter(event =>
        rawEventKindIs(event, 'item_consume') ||
        rawEventKindIs(event, 'ring_burst') ||
        matchesEffectInstance(event, effectInstanceId)
      );
      if (consumed.length) {
        return verdict('CONFIRMED', consumed.map(event => event.eventId), {
          eventKind: text(consumed[0]?.eventKind),
          itemName: text(consumed[0]?.itemName || rawMeta(consumed[0]).itemName),
        }, searched);
      }
      return preempted(searched);
    }

    if (kind === 'NEXT_ACTION_QUALITY_CHANGED' || kind === 'RULE_CHANGED') {
      /* 这两类的"收益"是内部估值不可验证，但"修正是否挂上"是可验证的物理事实。
         整条丢弃会连可验证的那一半也丢掉，所以只对施加事实做对账，不碰收益。 */
      const searched = ['state_apply', 'state_replace', 'state_remove', 'schedule_descriptor', 'snapshot_restore'];
      const applied = scoped(['state_apply', 'state_replace', 'state_remove', 'schedule_descriptor', 'snapshot_restore'])
        .filter(event => !['resisted', 'immune', 'evaded'].includes(text(event?.result)));
      if (applied.length) {
        return verdict('CONFIRMED', applied.map(event => event.eventId), {
          eventKind: text(applied[0]?.eventKind),
        }, searched);
      }
      const rejected = scoped(['state_apply', 'state_replace']).filter(event =>
        ['resisted', 'immune', 'evaded'].includes(text(event?.result))
      );
      if (rejected.length) {
        return verdict('MISSED', rejected.map(event => event.eventId), {
          result: text(rejected[0]?.result),
        }, searched);
      }
      return preempted(searched);
    }

    /* 决策内部估值（INCOMING_HEALTH_DELTA / COUNTER_AUTHORIZATION / HEALTH_ROUTE_CHANGED /
       RESPONSE_CONSUMPTION_ACTION_POOL 等）是反事实差分，基线世界从未发生，物理上无法验证，
       不参与对账，也不进战报的事实陈述。 */
    return verdict('UNVERIFIABLE', [], null, []);
  }

  function reconcileDecision(decision = {}, events = [], options = {}) {
    const predictions = collectPredictedOutcomes(decision);
    if (!predictions.length) return [];
    const directory = options?.directory instanceof Map ? options.directory : new Map();
    const remainingHpById = options?.remainingHpById instanceof Map ? options.remainingHpById : null;
    const scopedInput = Array.isArray(events) ? events.filter(Boolean) : [];
    const ledgerInput = Array.isArray(options?.ledgerEvents) ? options.ledgerEvents.filter(Boolean) : scopedInput;
    const deferredInput = Array.isArray(options?.deferredEvents) ? options.deferredEvents.filter(Boolean) : [];
    const factsById = new Map(), signatures = new Map(), conflictingIds = new Set();
    const inputPools = ledgerInput === scopedInput ? [scopedInput, deferredInput] : [scopedInput, ledgerInput, deferredInput];
    for (const pool of inputPools) for (const event of pool) {
      const id = text(event?.eventId);
      if (!id) continue;
      if (!factsById.has(id)) { factsById.set(id, event); continue; }
      const previous = factsById.get(id);
      if (previous === event) continue;
      if (!signatures.has(id)) signatures.set(id, reconciliationFactSignature(previous));
      if (signatures.get(id) !== reconciliationFactSignature(event)) conflictingIds.add(id);
    }
    const deduplicate = pool => {
      const seen = new Set();
      return pool.filter(event => {
        const id = text(event?.eventId);
        if (!id) return true;
        if (conflictingIds.has(id) || seen.has(id)) return false;
        seen.add(id);
        return true;
      });
    };
    const scopedEvents = deduplicate(scopedInput);
    const ledgerEvents = ledgerInput === scopedInput ? scopedEvents : deduplicate(ledgerInput);
    const conflictingEvents = conflictingIds.size ? [...new Set(inputPools.flat())]
      .filter(event => conflictingIds.has(text(event?.eventId))) : [];
    const scopedConflictIds = new Set(scopedInput.map(event => text(event?.eventId)).filter(id => conflictingIds.has(id)));
    const candidateId = text(decision?.selected?.candidateId);
    const actorId = text(decision?.actorId || decision?.selected?.declaration?.actorId);
    const opportunityId = text(decision?.opportunityId || decision?.selected?.declaration?.opportunityId);
    const matchedExecutionIds = new Set(ledgerEvents.filter(event =>
      rawEventKindIs(event, 'action_start') && text(event?.eventId) &&
      candidateId && actorId && text(event?.actorId) === actorId &&
      text(rawMeta(event).decisionCandidateId) === candidateId &&
      (!opportunityId || text(event?.opportunityId || rawMeta(event).opportunityId) === opportunityId)
    ).map(event => text(event?.actionId)).filter(Boolean));
    const declaredExecutionId = text(decision?.executedActionId);
    const declarationActionId = text(decision?.selected?.declaration?.actionId);
    const resolvedExecutionId = matchedExecutionIds.size === 1 ? [...matchedExecutionIds][0] : '';
    const executionIdentityConflict = matchedExecutionIds.size > 1 || conflictingEvents.some(event =>
      rawEventKindIs(event, 'action_start') && candidateId && actorId &&
      text(event?.actorId) === actorId && text(rawMeta(event).decisionCandidateId) === candidateId &&
      (!opportunityId || text(event?.opportunityId || rawMeta(event).opportunityId) === opportunityId)) ||
      Boolean(declaredExecutionId && resolvedExecutionId && declaredExecutionId !== resolvedExecutionId);
    const paymentActionIdsByActor = new Map();
    for (const event of scopedEvents) {
      if (!rawEventKindIs(event, 'action_start')) continue;
      const actionIdsForEvent = [event?.actionId, event?.sourceActionId]
        .map(text)
        .filter(Boolean);
      if (!actionIdsForEvent.length) continue;
      for (const actorRef of unique([event?.actorId, event?.actorName])
        .map(text)
        .filter(Boolean)) {
        if (!paymentActionIdsByActor.has(actorRef)) {
          paymentActionIdsByActor.set(actorRef, new Set());
        }
        for (const actionId of actionIdsForEvent) {
          paymentActionIdsByActor.get(actorRef).add(actionId);
        }
      }
    }
    const context = {
      actionExecuted: scopedEvents.some(event => rawEventKindIs(event, 'action_start')),
      preemptionEvent: scopedEvents.find(event => rawEventKindIs(event, ...preemptionEventKinds)) || null,
      directory,
      ledgerEvents,
      conflictingEvents,
      scopedConflictingEvents: conflictingEvents.filter(event =>
        scopedConflictIds.has(text(event?.eventId))),
      passiveScopedEvents: scopedEvents,
      passiveParentActorId: actorId,
      passiveParentCandidateId: candidateId,
      executedActionId: resolvedExecutionId || declaredExecutionId || declarationActionId,
      executionIdentityConflict,
      paymentActionIdsByActor,
      claimedPaymentEventIds: new Set(),
      exchangeMaxSequence: Math.max(0, ...scopedEvents.map(event => number(event?.sequence, 0))),
      /* 回合末结算的事实（持续伤害等）不属于任何交锋，必须单独供给，
         否则它们永远落在对账的作用域之外。 */
      deferredEvents: deduplicate(deferredInput),
      remainingHpOf: unitId => {
        if (!remainingHpById) return null;
        const found = remainingHpById.get(text(unitId));
        return Number.isFinite(Number(found)) ? Number(found) : null;
      },
    };
    return predictions
      .map(prediction => {
        let passive = null;
        const independentPassive = Object.hasOwn(prediction, 'passiveConsumerEvidence') ||
          prediction.sourceActionId?.startsWith('passive-consumer:') && prediction.sourceActionId !== declarationActionId;
        if (independentPassive) {
          passive = resolvePassivePrediction(prediction, context, declarationActionId, resolvedExecutionId);
          if (passive) prediction = passive.prediction;
        }
        if (prediction.kind !== 'SCHEDULED_HP_DELTA' && !executionIdentityConflict &&
            (resolvedExecutionId || declaredExecutionId) && declarationActionId && prediction.sourceActionId === declarationActionId) {
          prediction = { ...prediction, sourceActionId: context.executedActionId,
            effectInstanceId: prediction.effectInstanceId?.startsWith(`${declarationActionId}:`)
              ? context.executedActionId + prediction.effectInstanceId.slice(declarationActionId.length)
              : prediction.effectInstanceId };
        }
        const judged = independentPassive && !passive
          ? { status: 'UNCONFIRMED', actual: null, factIds: [], searchedEventKinds: [],
              matchDiagnostic: { likelyCause: 'PASSIVE_SOURCE_IDENTITY_UNVERIFIED' } }
          : judgePrediction(prediction, passive?.events || scopedEvents, context);
        if (judged.status === 'UNVERIFIABLE') return null;
        return {
          predictionId: prediction.predictionId,
          kind: prediction.kind,
          source: prediction.source,
          targetId: publicEntityId(directory, prediction.targetId),
          /* 目标可能是效果实例 ID（召唤类效果），directory 查不到时会原样透出内部串，
             必须再过一遍 playerSafeText 才能保证不漏。 */
          targetName: prediction.targetId
            ? playerSafeText(publicEntityName(directory, prediction.targetId, prediction.targetId), directory)
            : '',
          status: judged.status,
          expected: cloneValue(prediction.expected || {}),
          actual: judged.actual ? cloneValue(judged.actual) : null,
          magnitude: judged.magnitude ? cloneValue(judged.magnitude) : null,
          matchDiagnostic: judged.matchDiagnostic
            ? sanitizeDiagnosticForProjection(cloneValue(judged.matchDiagnostic), directory)
            : null,
          actualFactIds: judged.factIds,
          searchedEventKinds: judged.searchedEventKinds,
        };
      })
      .filter(Boolean);
  }

  /* 推演对账（用户 11-26「接上吧」）：旧引擎的预测（healthTrajectory、goalProjection）在新估值下是空的，「预测对实际」只剩这一手的即时结算。
     新估值每次决策都留出招记录（reasonRecord，正式游玩也记），这里核对选中那手的推演：
     ① 每人头两回合平均每回合挨的（round1[].takes2，占生命上限；没有时取 takes）对 实际从这次决策起两回合（到这个人两回合后第一次主动行动为止）每回合挨的（落下 + 护盾吸收 + 持续伤害跳血）；
        差在 max(5%, 预计的一半) 以内算准，两边都几乎不挨打的不列。
     ② 两回合内倒下的概率（round1[].pf2）对 实际到下一回合末是否已出局；推演给了确切倒下时刻的（falls[].time，从这次决策起算、
        取整到回合）另对实际出局的回合，差一回合以内算准。
     战斗中不透露 AI 的推导（用户 11-18）：玩家、回顾视图只在战斗结束后才有，开发视图一直有（projectNarrativeChainForVisibility）。 */
  const RACE_LOSS_TOLERANCE = 0.05;
  function reconcileRace(decision = {}, ledger = [], options = {}) {
    const record = decision?.reasonRecord;
    if (!record || record.schemaVersion !== 'r20-reason-1' || !record.chosen) return [];
    const directory = options?.directory instanceof Map ? options.directory : new Map();
    const hpMaxOf = unitId => Math.max(1, number(options?.hpMaxById?.get?.(text(unitId)), 1));
    const events = Array.isArray(ledger) ? ledger.filter(Boolean) : [];
    const round = number(decision?.round, 0), lastRound = Math.max(0, ...events.map(event => number(event?.round, 0)));
    // 对齐窗口：推演从这次决策那一刻往后两回合，实际同样取 从这次决策落地的第一个事件（带它的 opportunityId）到这个人两回合后第一次
    // 主动行动为止，战斗提前结束就算到结束（推演里倒下、打完之后也按 0 计）。窗口没走完的待定。
    const opportunityId = text(decision?.opportunityId), actorId = text(decision?.actorId);
    const start = opportunityId ? events.findIndex(event => text(rawMeta(event).opportunityId || event?.opportunityId) === opportunityId) : -1;
    const startRound = start >= 0 ? number(events[start].round, round) : round;
    const endAt = start < 0 ? -1 : events.findIndex((event, index) => index > start && rawEventKindIs(event, 'action_start') &&
      text(event?.actorId) === actorId && text(event?.actionRole).toUpperCase() === 'ACTIVE' && number(event?.round, 0) >= startRound + 2);
    const windowClosed = start >= 0 && (endAt >= 0 || options?.battleOver === true);
    const windowEvents = start < 0 ? [] : events.slice(start, endAt >= 0 ? endAt : events.length);
    const lossIn = unitId => windowEvents.reduce((sum, event) => {
      if (!rawEventHitsTarget(event, unitId)) return sum;
      const meta = rawMeta(event);
      if (rawEventKindIs(event, 'hit_result')) return sum + Math.max(0, number(event?.appliedDamage, 0)) + Math.max(0, number(meta.shieldAbsorb, 0));
      if (rawEventKindIs(event, 'state_tick') && /生命|hp/i.test(text(meta.resource || meta.resourceKey)) && number(meta.delta, 0) < 0) return sum - number(meta.delta, 0);
      return sum;
    }, 0);
    const two = value => Number(Number(value).toFixed(2));
    const rows = [];
    for (const row of Array.isArray(record.chosen.round1) ? record.chosen.round1 : []) {
      const unitId = text(row?.id), expected = Number(row?.takes2 ?? row?.takes);
      if (!unitId || !Number.isFinite(expected)) continue;
      if (!windowClosed) {
        if (expected > 0.005) rows.push({ kind: 'RACE_ROUND_LOSS', unitId, status: 'UNCONFIRMED', expected: { share: two(expected) }, actual: null, factIds: [] });
        continue;
      }
      const actual = lossIn(unitId) / 2 / hpMaxOf(unitId);
      if (!(expected > 0.005) && !(actual > 0.005)) continue;
      // 计入的事件（落下、护盾吸收、跳血），开发视图可下钻。
      const factIds = windowEvents.filter(event => rawEventHitsTarget(event, unitId) && (rawEventKindIs(event, 'hit_result')
        ? number(event?.appliedDamage, 0) + number(rawMeta(event).shieldAbsorb, 0) > 0 : rawEventKindIs(event, 'state_tick') && number(rawMeta(event).delta, 0) < 0))
        .map(event => text(event?.eventId)).filter(Boolean);
      rows.push({ kind: 'RACE_ROUND_LOSS', unitId, status: Math.abs(actual - expected) <= Math.max(RACE_LOSS_TOLERANCE, 0.5 * expected) ? 'CONFIRMED' : 'MISSED',
        expected: { share: two(expected) }, actual: { share: two(actual) }, factIds });
    }
    const fellOf = unitId => events.find(event => rawEventKindIs(event, 'state_apply') && text(event?.actionType) === 'incapacitation' && rawEventHitsTarget(event, unitId)) || null;
    // 推演按存活概率逐步降（FALL_DIST），多半不给确切的倒下时刻（falls 为空）：核对「两回合内倒下的概率」pf2 对 实际到下一回合末是否已出局——
    // 概率 ≥ 50% 而倒了、或 < 50% 而没倒算准；概率不到 5% 又没倒的不列。
    for (const row of Array.isArray(record.chosen.round1) ? record.chosen.round1 : []) {
      const unitId = text(row?.id), chance = Number(row?.pf2);
      if (!unitId || !Number.isFinite(chance)) continue;
      const fell = fellOf(unitId), fellBy = !!fell && number(fell.round, 0) <= round + 1;
      if (!(chance >= 0.05) && !fellBy) continue;
      const settled = fellBy || lastRound > round + 1 || options?.battleOver === true;
      rows.push({ kind: 'RACE_FALL_CHANCE', unitId, status: !settled ? 'UNCONFIRMED' : (chance >= 0.5) === fellBy ? 'CONFIRMED' : 'MISSED',
        expected: { chance: two(chance), byRound: round + 1 }, actual: settled ? { fell: fellBy, ...(fell ? { round: number(fell.round, 0) } : {}) } : null,
        factIds: fell?.eventId ? [text(fell.eventId)] : [] });
    }
    for (const fall of Array.isArray(record.chosen.falls) ? record.chosen.falls : []) {
      const unitId = text(fall?.id), time = Number(fall?.time);
      if (!unitId || !Number.isFinite(time)) continue;
      const predicted = round + Math.floor(Math.max(0, time));
      const fell = fellOf(unitId);
      const observed = fell ? number(fell.round, 0) : null;
      rows.push({ kind: 'RACE_FALL', unitId, status: observed !== null ? (Math.abs(observed - predicted) <= 1 ? 'CONFIRMED' : 'MISSED') : options?.battleOver ? 'MISSED' : 'UNCONFIRMED',
        expected: { round: predicted }, actual: observed !== null ? { round: observed } : null, factIds: fell?.eventId ? [text(fell.eventId)] : [] });
    }
    return rows.map(({ unitId, ...row }) => ({ ...row, opportunityId, targetId: publicEntityId(directory, unitId),
      targetName: playerSafeText(publicEntityName(directory, unitId, unitId), directory) }));
  }

  function summarizeReconciliation(reconciliation = []) {
    const rows = Array.isArray(reconciliation) ? reconciliation : [];
    const countOf = status => rows.filter(row => text(row?.status) === status).length;
    return {
      total: rows.length,
      confirmed: countOf('CONFIRMED'),
      missed: countOf('MISSED'),
      preempted: countOf('PREEMPTED'),
      unconfirmed: countOf('UNCONFIRMED'),
      /* 效果确认了但数值对不上、且找不到折减成因——预演与运行时结算分叉的检出计数。 */
      magnitudeUnexplained: rows.filter(row => row?.magnitude?.unexplained === true).length,
      predictionExceedsTargetHp: rows.filter(row => row?.magnitude?.exceedsTargetHp === true).length,
      rawDamageModelDiverged: rows.filter(row => row?.magnitude?.rawModelDiverged === true).length,
      rawDamageModelMeasured: rows.filter(row => typeof row?.magnitude?.rawModelDiverged === 'boolean').length,
      expectationObservationComparisons: rows.filter(row => row?.magnitude?.comparisonBasis === 'EXPECTATION_VS_SINGLE_OBSERVATION').length,
    };
  }

  /* 从战斗初始快照建立"单位→剩余生命"索引，供对账做预演自洽性检查。
     这是决策发生前的可见生命，与预演侧裁剪所用的基线同源。 */
  // 推演对账用：战斗开始时每人的生命上限（与 buildRemainingHpIndex 同源）。
  function buildHpMaxIndex(draft = {}) {
    const index = new Map();
    snapshotUnits(draft?.initialSnapshot || {}).forEach(entry => {
      const unit = entry?.unit || {};
      const hpMax = Number(unit?.hp_max ?? unit?.HP上限 ?? unit?.属性?.HP上限);
      if (!Number.isFinite(hpMax) || !(hpMax > 0)) return;
      unique([unit?.id, unit?.name, unit?.名称, unit?.unitId]).map(text).filter(Boolean).forEach(key => { if (!index.has(key)) index.set(key, hpMax); });
    });
    return index;
  }

  function buildRemainingHpIndex(draft = {}) {
    const index = new Map();
    snapshotUnits(draft?.initialSnapshot || {}).forEach(entry => {
      const unit = entry?.unit || {};
      const hp = Number(unit?.hp ?? unit?.HP ?? unit?.属性?.HP);
      if (!Number.isFinite(hp)) return;
      unique([unit?.id, unit?.name, unit?.名称, unit?.unitId])
        .map(text)
        .filter(Boolean)
        .forEach(key => {
          if (!index.has(key)) index.set(key, Math.max(0, hp));
        });
    });
    return index;
  }

  /*
   * 威胁快照（链路无关）
   *
   * "某单位正在蓄力"必须来自真实的 charge_start/charge_progress 事实，不能从决策问题标签反推。
   * naturalActionBudget = 40 是运行时的自然行动预算；剩余前摇 <= 40 表示该蓄力会在下一个
   * 自然行动窗口内打出——这是运行时判定"可见蓄力威胁"和"防守姿态是否值得保留"时用的同一个阈值
   * （BattleRuntime_Module.js:1374-1392 与 :5094-5110），战报沿用它以保证口径一致。
   */
  const naturalActionBudget = 40;
  const chargeOpenEventKinds = Object.freeze(['charge_start', 'charge_progress']);

  function chargeRemainingCastTime(event = {}) {
    const meta = rawMeta(event);
    const candidates = [
      meta.remainingCastTime,
      meta.cast_time,
      meta.castTime,
      event?.castTimePoints,
    ];
    const found = candidates.find(value => Number.isFinite(Number(value)));
    return Number.isFinite(Number(found)) ? Math.max(0, Number(found)) : null;
  }

  function buildThreatContext(events = [], options = {}) {
    const directory = options?.directory || new Map();
    const upToSequence = Number.isFinite(Number(options?.upToSequence))
      ? Number(options.upToSequence)
      : Number.MAX_SAFE_INTEGER;
    const observerId = text(options?.observerId);
    const ordered = (Array.isArray(events) ? events.filter(Boolean) : [])
      .filter(event => number(event?.sequence, 0) < upToSequence)
      .sort((left, right) => number(left?.sequence, 0) - number(right?.sequence, 0));

    /* 蓄力链按 actorId 归并，不按 actionId。
       运行时的蓄力状态存在 unit.蓄力技能 这个单值字段上，所以一个单位同时最多只有一个
       未结算蓄力；而 charge_progress 实测写出的 actionId 是空串（只有 opportunityId 有值），
       按 actionId 归并会整条漏掉。actorId 是这条链上唯一可靠的键。
       charge_start/charge_progress 开链或续链，charge_interrupt 作废，
       同一单位出现 action_start 表示蓄力已兑现。 */
    const chargeByActor = new Map();
    ordered.forEach(event => {
      const kind = text(event?.eventKind);
      const chargeActorId = text(event?.actorId);
      if (!chargeActorId) return;
      if (chargeOpenEventKinds.includes(kind)) {
        chargeByActor.set(chargeActorId, event);
        return;
      }
      if (kind === 'charge_interrupt' || kind === 'action_start') chargeByActor.delete(chargeActorId);
    });

    const pendingCharges = [...chargeByActor.values()].map(event => {
      const remainingCastTime = chargeRemainingCastTime(event);
      const remainingOpportunityCount = Number.isFinite(Number(rawMeta(event).remainingOpportunityCount))
        ? Math.max(0, Number(rawMeta(event).remainingOpportunityCount))
        : null;
      const targetIds = rawEventTargets(event);
      return {
        sourceFactId: text(event?.eventId),
        actorId: publicEntityId(directory, event?.actorId),
        actorName: publicEntityName(directory, event?.actorId, event?.actorName),
        actionName: playerSafeText(event?.actionName || event?.finalActionName, directory),
        remainingCastTime,
        remainingOpportunityCount,
        /* 只有剩余前摇 <= 自然行动预算时，这次蓄力才会在下一个窗口内兑现，
           此前它对当前决策不构成即时威胁。 */
        imminent: Number.isFinite(remainingCastTime) && remainingCastTime <= naturalActionBudget,
        targetIds: targetIds.map(value => publicEntityId(directory, value)).filter(Boolean),
        targetNames: targetIds.map(value => publicEntityName(directory, value, value)).filter(Boolean),
        /* 目标为空的蓄力在运行时语义里等于"威胁全体"，不能当成无目标略过。 */
        targetsObserver: !targetIds.length ||
          (!!observerId && targetIds.includes(observerId)),
      };
    });

    /* 反应/反击窗口：开窗事件出现后，若同 opportunityId 已有 action_start 消费，
       或已出现 lost_opportunity/blocked_action，则该窗口不再开放。 */
    const consumedOpportunityIds = new Set(
      ordered
        .filter(event => rawEventKindIs(event, 'action_start', 'lost_opportunity', 'blocked_action'))
        .map(event => text(event?.opportunityId))
        .filter(Boolean),
    );
    const openWindows = ordered
      .filter(event => rawEventKindIs(event, 'reaction_window', 'counter_window'))
      .filter(event => {
        const opportunityId = text(event?.opportunityId);
        return !opportunityId || !consumedOpportunityIds.has(opportunityId);
      })
      .map(event => ({
        sourceFactId: text(event?.eventId),
        kind: text(event?.eventKind),
        ownerId: publicEntityId(directory, event?.actorId),
        ownerName: publicEntityName(directory, event?.actorId, event?.actorName),
        sourceActorName: publicEntityName(
          directory,
          rawMeta(event).sourceActorId || event?.sourceActorId,
          text(rawMeta(event).sourceActorId || event?.sourceActorId),
        ),
      }));

    return {
      pendingCharges: pendingCharges.filter(charge => charge.imminent || charge.remainingCastTime === null),
      deferredCharges: pendingCharges.filter(charge => !charge.imminent && charge.remainingCastTime !== null),
      openWindows,
    };
  }

  /*
   * 决策链中立契约（B 层）
   *
   * 战报只认这份契约，不认任何具体决策引擎的词汇。契约刻意不含 HEPP/Pareto/temperature 这类
   * 引擎专有概念：narrowing 的阶段名由适配器提供，selectionLabel 是不透明字符串，
   * 战报层不解释它们的语义，只负责如实转述。换引擎时只需新写一个适配器。
   *
   * wasOptimal 是契约里最关键的字段：它把"引擎明知有更高排名的候选却选了别的"
   * （R8 的 SEEDED_SOFTMAX）表达成任何引擎都能回答的布尔量。没有它，战报会把随机抽样
   * 说成"因为它更好"，这是对实际链路最严重的失真。
   */
  /*
   * 排除码说明表。
   *
   * 必须明确：下面三个字段全部是对引擎判定条件的**静态转述**，不是逐次决策的证据提取。
   * draft 里每个候选只带一个 rejectionCode 字符串，判定当时的机会对象、机会列表、
   * 排期事件、资源消耗都没有随之落盘，所以这里不可能给出"这一次为什么"的实证。
   *
   * 由此产生一条硬约束：**转述不得引入判定条件之外的事实断言**。
   * 反例（已修正）：把 ACTIVE_DEFENSE_WITHOUT_WINDOW_VALUED 写成"这一刻没有人在攻击他"——
   * 该码判的是本次行动机会的授权类型不属于防御类，实测同一回合对手确实在攻击，
   * 这句转述凭空断言了一个 draft 无法支持、且被 ledger 证伪的世界状态。
   *
   * text    给 AI 与开发者：贴近判定条件本身
   * player  给玩家：只换措辞，不加信息
   * checked 折叠区展开：引擎实际检查了什么，供追查
   */
  const r8RejectionChecks = Object.freeze({
    ACTIVE_DEFENSE_WITHOUT_WINDOW_VALUED: {
      text: '没有可用的防御窗口',
      /* 这里曾经写成"这一刻没有人在攻击他"——那是错的。
         hasDefenseWindow 判的是"本次行动机会的授权类型是否属于防御类"，
         与"有没有人在攻击他"是两回事：实测同一回合里对手确实在攻击，
         但行动者自己那次机会的 grantType 是 natural，防御依然无从生效。
         而 grantType 不在 draft 里（只有 opportunityId 字符串），无法据此断言世界状态，
         所以玩家版只陈述可确证的部分，不补一个查不到的原因。 */
      player: '防御和闪避在这次出手机会上无法生效',
      checked: '本次机会是否为防御授权、是否存在来袭动作、是否为反击窗口、机会列表与排期事件中是否存在防御授权',
    },
    CONTROL_WINDOW_NOT_REALIZABLE: {
      text: '控制效果落不到目标的真实行动窗口上',
      player: '就算控制住对方，对方本来也没有会被打断的行动',
      checked: '路线含行动取消效果，但行动池投影里没有可兑现的取消项，且直接生命轨迹为零',
    },
    SUMMON_WINDOW_NOT_REALIZABLE: {
      text: '召唤物没有可兑现的行动窗口',
      player: '召唤出来也来不及行动',
      checked: '路线含召唤窗口效果，但行动池投影里没有可兑现的召唤项，且无终局、无直接生命轨迹、无其他行动池收益',
    },
    ZERO_MARGINAL_WITH_COST: {
      text: '要付出代价但没有收益',
      /* 代价可能是行动机会、反应机会、资源或不可逆资产四者之一，
         但 declaration 在 draft 里只留了 actionId/actorId/actionKind/targetIds，
         没有 resourceCosts，无法判断是哪一种——所以不能写死成"占掉出手机会"。 */
      player: '要付出代价，却换不到任何好处',
      checked: '目标效用不大于零，同时该动作会消耗行动机会、反应机会或资源',
    },
    UNCOMPENSATED_SELF_DESTRUCTION: {
      text: '会让自己倒下且换不来终局',
      player: '这么打自己会先倒下，而且换不来胜负',
      checked: '生命轨迹显示行动者自身生命归零，且该路线不满足终局条件',
    },
    AVOIDABLE_IRREVERSIBLE_OVERREACH_SELECTED: {
      text: '存在同等收益但浪费更少的替代方案',
      player: '有别的打法效果一样，但不会白白浪费伤害',
      checked: '该路线造成阈值后溢出击杀，而另有候选收益不更低、最坏损失不更高、溢出更少且不产生同样的击杀',
    },
  });

  function rejectionReasonText(reasonCode = '') {
    const code = text(reasonCode);
    if (!code) return '';
    return text(r8RejectionChecks[code]?.text) || text(rejectionLabels[code]) || code;
  }

  function rejectionReasonChecked(reasonCode = '') {
    return text(r8RejectionChecks[text(reasonCode)]?.checked);
  }

  /* 玩家版排除原因：必须自带"为什么"，不能只是把内部码换个说法。
     没有玩家版模板时回落到 AI 版，宁可生硬也不编。 */
  function rejectionReasonPlayerText(reasonCode = '') {
    const code = text(reasonCode);
    if (!code) return '';
    if (/^R9V2_/i.test(code)) return '当前公开条件下未满足这条回应路线';
    return text(r8RejectionChecks[code]?.player) || rejectionReasonText(code);
  }

  function adaptR8DecisionTrace(decision = {}, directory = new Map()) {
    const auditRows = Array.isArray(decision?.candidateAudit) && decision.candidateAudit.length
      ? decision.candidateAudit
      : Array.isArray(decision?.scoreAudit) ? decision.scoreAudit : [];
    const selectedId = text(decision?.selected?.candidateId);
    const rows = auditRows.map(candidate => {
      const reasonCode = text(candidate?.rejectionCode);
      const isSelected = candidate?.selected === true ||
        (!!selectedId && text(candidate?.candidateId) === selectedId);
      const projectedCandidate = publicCandidate(candidate, directory);
      const goalProjection = candidate?.goalProjection || {};
      const expectedCandidateUtility = number(goalProjection?.expectedCandidateUtility, 0);
      const expectedNoOpUtility = number(goalProjection?.expectedNoOpUtility, 0);
      return {
        candidateId: text(candidate?.candidateId),
        actionId: text(candidate?.declaration?.actionId || candidate?.candidateId),
        name: candidateDisplayLabel(projectedCandidate),
        actionName: projectedCandidate.actionName,
        actionKind: projectedCandidate.actionKind,
        targetNames: [...projectedCandidate.targetNames],
        pareto: candidate?.pareto !== false,
        outcomeKinds: unique(candidate?.primaryRoute?.outcomeKinds || []),
        status: isSelected ? 'SELECTED' : reasonCode ? 'EXCLUDED' : 'CONSIDERED',
        reasonCode,
        reasonText: rejectionReasonText(reasonCode),
        reasonPlayerText: rejectionReasonPlayerText(reasonCode),
        reasonChecked: rejectionReasonChecked(reasonCode),
        rank: Number.isFinite(Number(candidate?.normalizedUtility))
          ? Number(candidate.normalizedUtility)
          : null,
        tradeoffVector: {
          objectiveUtilityHEPP: number(
            candidate?.objectiveUtilityHEPP ??
              candidate?.objectiveUtility ??
              candidate?.vector?.objectiveUtilityHEPP,
            0,
          ),
          informationValueHEPP: number(candidate?.vector?.informationValueHEPP, 0),
          assetReserve: number(candidate?.vector?.assetReserve, 0),
          survivalLowerBound: number(candidate?.vector?.survivalLowerBound, 0),
          worstTailLossHEPP: number(candidate?.vector?.worstTailLossHEPP, 0),
          discardedOverkillPP: number(candidate?.vector?.discardedOverkillPP, 0),
        },
        publicProjection: {
          scope: text(goalProjection?.scope),
          sourceType: text(goalProjection?.sourceType),
          expectedCandidateUtility,
          expectedNoOpUtility,
          goalUtilityDelta: expectedCandidateUtility - expectedNoOpUtility,
          informationValue: number(
            goalProjection?.informationValueHEPP ??
              candidate?.vector?.informationValueHEPP,
            0,
          ),
        },
        publicProjectionAvailable: Boolean(
          goalProjection &&
          typeof goalProjection === 'object' &&
          Object.hasOwn(goalProjection, 'expectedCandidateUtility') &&
          Object.hasOwn(goalProjection, 'expectedNoOpUtility') &&
          [goalProjection.expectedCandidateUtility, goalProjection.expectedNoOpUtility]
            .every(value =>
              (typeof value === 'number' ||
                (typeof value === 'string' && value.trim() !== '')) &&
              Number.isFinite(Number(value)),
            ),
        ),
      };
    });

    const formalAlternativeCandidateIds = Array.isArray(decision?.alternatives)
      ? decision.alternatives
        .map(candidate => text(candidate?.candidateId))
        .filter(Boolean)
      : [];

    const viable = rows.filter(row => row.status !== 'EXCLUDED');
    const ranked = viable
      .filter(row => Number.isFinite(row.rank))
      .sort((left, right) => right.rank - left.rank);
    const topRanked = ranked[0] || null;
    const selectedRow = rows.find(row => row.status === 'SELECTED') || null;
    const topRankedTieCount = topRanked
      ? ranked.filter(row =>
          Math.abs(number(row.rank, 0) - number(topRanked.rank, 0)) <= 1e-9
        ).length
      : 0;
    const candidateCount = Math.max(rows.length, number(decision?.candidateCount, 0));
    const paretoCount = Math.max(0, number(decision?.paretoCount, 0));

    /* 收敛过程：阶段名在这里落地，战报层拿到的只是"阶段标签 + 前后数量 + 淘汰原因分布"。 */
    const droppedReasons = [...rows
      .filter(row => row.status === 'EXCLUDED')
      .reduce((counts, row) => {
        const key = row.reasonCode || 'UNSPECIFIED';
        counts.set(key, (counts.get(key) || 0) + 1);
        return counts;
      }, new Map())
      .entries()]
      .map(([reasonCode, count]) => ({
        reasonCode,
        reasonText: rejectionReasonText(reasonCode),
        reasonPlayerText: rejectionReasonPlayerText(reasonCode),
        count,
      }))
      .sort((left, right) => right.count - left.count || left.reasonCode.localeCompare(right.reasonCode));

    const narrowing = [
      { stage: '候选生成', before: 0, after: candidateCount, droppedReasons: [] },
      { stage: '硬排除', before: candidateCount, after: viable.length, droppedReasons },
    ];
    if (paretoCount > 0 && paretoCount < viable.length) {
      narrowing.push({ stage: '非支配筛选', before: viable.length, after: paretoCount, droppedReasons: [] });
    }
    narrowing.push({
      stage: '选择',
      before: paretoCount > 0 ? paretoCount : viable.length,
      after: selectedRow ? 1 : 0,
      droppedReasons: [],
    });

    const selectionLabel = text(decision?.decisionProfile?.selectionMode);
    const wasOptimal = !selectedRow || !topRanked
      ? null
      : selectedRow.candidateId === topRanked.candidateId ||
        Math.abs(number(selectedRow.rank, 0) - number(topRanked.rank, 0)) <= 1e-9;

    return {
      engineLabel: text(decision?.decisionEngine) || 'UNKNOWN',
      candidateCount,
      candidates: rows,
      narrowing,
      selectionLabel,
      /* 引擎选中的是不是它自己排第一的候选。false 表示引擎明知有更高排名者，
         战报必须如实说明这是在可接受范围内的取舍，不能说成"因为它更好"。 */
      wasOptimal,
      topRankedTieCount,
      selectedTiedAtTop: !!selectedRow && !!topRanked &&
        Math.abs(number(selectedRow.rank, 0) - number(topRanked.rank, 0)) <= 1e-9,
      topRankedName: wasOptimal === false ? text(topRanked?.name) : '',
      rankGap: wasOptimal === false && selectedRow && topRanked
        ? Number((number(topRanked.rank, 0) - number(selectedRow.rank, 0)).toFixed(4))
        : null,
      alternativeSelection: Array.isArray(decision?.alternatives) ? 'FORMAL' : 'PARETO_FALLBACK',
      formalAlternativeCandidateIds: Object.freeze(formalAlternativeCandidateIds),
    };
  }

  const linearRejectionLabels = Object.freeze({
    ACTOR_DISABLED: '行动者无法行动',
    ACTOR_TERMINAL: '行动者已退场',
    TARGET_EMPTY: '目标为空',
    INVALID_OPTION_VALUE: '选项值不合法',
    MISSING_REQUIRED_FIELD: '缺少必需字段',
    UNKNOWN_STATE: '状态未知',
    UNKNOWN_RULE: '规则未知',
    AMBIGUOUS_TAUNT_TARGET: '嘲讽目标不明确',
    ILLEGAL_TARGET: '目标不合法',
    RESOURCE_INSUFFICIENT: '资源不足',
  });

  /* 轻量线性评分（R9V2_LINEAR / LINEAR_SCORE_V1）决策轨迹适配器。
     行来自 decision.candidateAudit/scoreAudit；排名即模型分数；
     decision.decomposition 携带同源 DecisionContributionTraceV1 文档，
     供 buildDecisionTimeExplanations 用中文理由层重投影。不构造任何
     HEPP/Pareto/路线字段；EXCLUDED 仅来自硬排除审计。 */
  function adaptLinearDecisionTrace(decision = {}, directory = new Map()) {
    const auditRows = Array.isArray(decision?.candidateAudit) && decision.candidateAudit.length
      ? decision.candidateAudit
      : Array.isArray(decision?.scoreAudit) ? decision.scoreAudit : [];
    const selectedId = text(decision?.selected?.candidateId);
    const hardExcludedIds = new Set(
      (Array.isArray(decision?.hardExclusionAudit) ? decision.hardExclusionAudit : [])
        .map(entry => text(entry?.candidateId))
        .filter(Boolean),
    );
    const formalAlternativeIds = new Set(
      (Array.isArray(decision?.alternatives) ? decision.alternatives : [])
        .map(candidate => text(candidate?.candidateId))
        .filter(Boolean),
    );
    const rows = auditRows.map(candidate => {
      const rawId = text(candidate?.candidateId);
      const isSelected = candidate?.selected === true ||
        (!!selectedId && rawId === selectedId);
      const statusOf = text(candidate?.status).toUpperCase();
      const rejectionCode = text(candidate?.rejectionCode);
      const status = isSelected ? 'SELECTED'
        : statusOf === 'EXCLUDED' ? 'EXCLUDED'
        : statusOf === 'SELECTED' ? 'SELECTED'
        : hardExcludedIds.has(rawId) || rejectionCode ? 'EXCLUDED'
        : 'CONSIDERED';
      const explicitName = text(candidate?.name);
      const projected = publicCandidate(candidate, directory);
      const name = explicitName
        ? playerSafeText(explicitName, directory)
        : candidateDisplayLabel(projected);
      const score = Number.isFinite(Number(candidate?.score))
        ? Number(candidate.score)
        : Number.isFinite(Number(candidate?.normalizedUtility))
          ? Number(candidate.normalizedUtility)
          : null;
      const reasonCode = rejectionCode;
      return {
        candidateId: rawId,
        actionId: text(candidate?.declaration?.actionId || candidate?.actionId || rawId),
        name,
        actionName: text(candidate?.actionName || projected.actionName),
        actionKind: text(candidate?.actionKind || projected.actionKind),
        targetNames: unique(
          Array.isArray(candidate?.targetNames) ? candidate.targetNames : projected.targetNames,
        ).map(text).filter(Boolean),
        status,
        reasonCode,
        reasonText: rejectionReasonText(reasonCode) || linearRejectionLabels[reasonCode] || '',
        reasonPlayerText: rejectionReasonPlayerText(reasonCode) || linearRejectionLabels[reasonCode] || '',
        reasonChecked: rejectionReasonChecked(reasonCode) || !!linearRejectionLabels[reasonCode],
        rank: score,
        score,
        publicProjection: {
          scope: '',
          sourceType: 'LINEAR_SCORE_V1',
          expectedCandidateUtility: 0,
          expectedNoOpUtility: 0,
          goalUtilityDelta: 0,
          informationValue: 0,
        },
        publicProjectionAvailable: false,
        tradeoffVector: {},
      };
    });
    const candidateCount = Math.max(rows.length, number(decision?.candidateCount, 0));
    const viable = rows.filter(row => row.status !== 'EXCLUDED');
    const ranked = viable
      .filter(row => Number.isFinite(row.rank))
      .sort((left, right) => right.rank - left.rank);
    const topRanked = ranked[0] || null;
    const selectedRow = rows.find(row => row.status === 'SELECTED') || null;
    const topRankedTieCount = topRanked
      ? ranked.filter(row =>
          Math.abs(number(row.rank, 0) - number(topRanked.rank, 0)) <= 1e-9
        ).length
      : 0;
    const droppedReasons = [...rows
      .filter(row => row.status === 'EXCLUDED')
      .reduce((counts, row) => {
        const key = row.reasonCode || 'UNSPECIFIED';
        const current = counts.get(key);
        if (current) {
          current.count += 1;
        } else {
          counts.set(key, {
            reasonCode: key,
            reasonText: row.reasonText,
            reasonPlayerText: row.reasonPlayerText,
            count: 1,
          });
        }
        return counts;
      }, new Map())
      .values()]
      .sort((left, right) => right.count - left.count || left.reasonCode.localeCompare(right.reasonCode));
    const narrowing = [
      { stage: '候选生成', before: 0, after: candidateCount, droppedReasons: [] },
      { stage: '硬排除', before: candidateCount, after: viable.length, droppedReasons },
      { stage: '选择', before: viable.length, after: selectedRow ? 1 : 0, droppedReasons: [] },
    ];
    const wasOptimal = !selectedRow || !topRanked
      ? null
      : selectedRow.candidateId === topRanked.candidateId ||
        Math.abs(number(selectedRow.rank, 0) - number(topRanked.rank, 0)) <= 1e-9;
    return {
      engineLabel: 'R9V2_LINEAR',
      // 新估值的出招记录（BattleDecision r20ReasonRecord，T24 第 4 步）：引擎自己的估值推导，不是战报推测的意图。
      reasonRecord: decision?.reasonRecord && typeof decision.reasonRecord === 'object' && !decision.reasonRecord.error ? decision.reasonRecord : null,
      candidateCount,
      candidates: rows,
      narrowing,
      selectionLabel: text(decision?.selected?.selectionMode) || 'R9V2_LINEAR_DIRECT',
      wasOptimal,
      topRankedTieCount,
      selectedTiedAtTop: !!selectedRow && !!topRanked &&
        Math.abs(number(selectedRow.rank, 0) - number(topRanked.rank, 0)) <= 1e-9,
      topRankedName: wasOptimal === false ? text(topRanked?.name) : '',
      rankGap: wasOptimal === false && selectedRow && topRanked
        ? Number((number(topRanked.rank, 0) - number(selectedRow.rank, 0)).toFixed(4))
        : null,
      alternativeSelection: formalAlternativeIds.size ? 'FORMAL' : 'LINEAR_TOP_SCORE',
      formalAlternativeCandidateIds: Object.freeze([...formalAlternativeIds]),
      linearDecomposition: decision?.decomposition &&
        typeof decision.decomposition === 'object'
        ? decision.decomposition
        : null,
      candidateBinding: decision?.candidateBinding &&
        typeof decision.candidateBinding === 'object'
        ? decision.candidateBinding
        : null,
    };
  }

  function adaptDecisionTrace(decision = {}, directory = new Map()) {
    /* 目前只有 R8 一个适配器。换引擎时在这里按 decisionEngine 增派新适配器，
       战报层与 UI 层不需要任何改动。 */
    const engineLabel = text(decision?.decisionEngine).toUpperCase();
    if (
      engineLabel === 'R9V2_LINEAR' ||
      engineLabel === 'LINEAR_SCORE_V1' ||
      engineLabel.endsWith('_LINEAR')
    ) {
      return adaptLinearDecisionTrace(decision, directory);
    }
    return adaptR8DecisionTrace(decision, directory);
  }

  function publicCandidate(candidate = {}, directory = new Map()) {
    const declaration = candidate?.declaration || {};
    const isCounterDecline = candidate?.counterDeclineFallback === true;
    const eaterIds = Array.isArray(declaration?.delivery?.eat) ? declaration.delivery.eat : [];
    const displayTargetIds = eaterIds.length ? unique(eaterIds) : text(declaration?.creationRecipientId)
      ? [declaration.creationRecipientId]
      : unique(candidate?.targetIds || declaration?.targetIds || []);
    const rawActionName = text(
      candidate?.actionName ||
      candidate?.sourceActionName ||
      declaration?.skill?.name ||
      declaration?.skill?.魂技名 ||
      '',
    );
    const actionName = rawActionName && rawActionName !== text(candidate?.actionKind)
      ? rawActionName
      : actionKindLabels[text(candidate?.actionKind)] || rawActionName || '未命名行动';
    return {
      actionName: playerSafeText(isCounterDecline ? '放弃反击' : actionName, directory),
      actionKind: isCounterDecline ? 'COUNTER_DECLINE' : text(candidate?.actionKind || declaration?.actionKind),
      targetIds: isCounterDecline
        ? []
        : unique(
            displayTargetIds
              .map(value => publicEntityId(directory, value))
              .filter(Boolean),
          ),
      targetNames: isCounterDecline
        ? []
        : unique(
            displayTargetIds
              .map(value => publicEntityName(directory, value, value))
              .filter(Boolean),
          ),
      classification: classificationLabels[text(candidate?.classification)] || classificationLabels.VIABLE,
      rejectionReason: rejectionLabels[text(candidate?.rejectionCode)] || '',
    };
  }


  function candidateDisplayLabel(candidate = {}) {
    const actionKind = text(candidate?.actionKind).toUpperCase();
    const action = actionKind === 'WITHDRAW' ? (text(candidate?.actionName) === '认输' ? '认输' : '撤离') : text(candidate?.actionName || '行动');
    const targets = unique(candidate?.targetNames || []);
    const omitSelfTarget = ['DEFEND', 'EVADE', 'OBSERVE', 'WITHDRAW'].includes(actionKind);
    return targets.length && !omitSelfTarget ? `【${action}】（目标：${targets.join('、')}）` : `【${action}】`;
  }











  function compactEntityNames(values = []) {
    const names = unique(values);
    if (names.length <= 3) return names.join('、');
    return `${names.slice(0, 3).join('、')}等${names.length}人`;
  }

  function summarizeResponseFactGroup(responses = []) {
    const consumed = new Set();
    const summaries = [];
    const group = (eventKinds, keyOf, summarize) => {
      const grouped = new Map();
      responses.filter(fact => eventKinds.includes(fact.eventKind)).forEach(fact => {
        const key = keyOf(fact);
        if (!grouped.has(key)) grouped.set(key, []);
        grouped.get(key).push(fact);
      });
      grouped.forEach(facts => {
        facts.forEach(fact => consumed.add(fact.factId));
        summaries.push(facts.length === 1 ? facts[0].summary : summarize(facts));
      });
    };
    group(['reaction_window'], fact => /不可用/.test(fact.summary) ? 'UNAVAILABLE' : 'AVAILABLE', facts => {
      const names = compactEntityNames(facts.map(fact => fact.actorName));
      return `${names}的即时反应窗口${/不可用/.test(facts[0].summary) ? '不可用' : '已建立'}`;
    });
    group(['dodge'], fact => `${fact.targetName}|${fact.resultState}`, facts => {
      const names = compactEntityNames(facts.map(fact => fact.actorName));
      return `${names}尝试闪避${facts[0].targetName || '来源攻击者'}的攻势，结果为${facts[0].resultState}`;
    });
    group(['defend', 'guard'], fact => {
      const ratio = fact.numericTokens.find(token => token.label === '承伤比例');
      return `${fact.eventKind}|${fact.actionName}|${fact.targetName}|${number(ratio?.value, -1)}`;
    }, facts => {
      const names = compactEntityNames(facts.map(fact => fact.actorName));
      const ratio = facts[0].numericTokens.find(token => token.label === '承伤比例');
      const mitigation = ratio ? `，将本次伤害压至${Math.round(number(ratio.value, 0) * 10) / 10}%` : '，防御已生效';
      return `${names}分别以【${facts[0].actionName}】应对${facts[0].targetName || '来源攻击者'}的攻势${mitigation}`;
    });
    group(['counter_window'], fact => /未能成立/.test(fact.summary) ? 'MISSED' : 'OPENED', facts => {
      const names = compactEntityNames(facts.map(fact => fact.actorName));
      return `${names}的反击窗口${/未能成立/.test(facts[0].summary) ? '未能成立' : '已成立'}`;
    });
    group(['counter'], fact => `${fact.actionName}|${fact.targetName}|${/放弃/.test(fact.summary)}`, facts => {
      const names = compactEntityNames(facts.map(fact => fact.actorName));
      return /放弃/.test(facts[0].summary)
        ? `${names}放弃对${facts[0].targetName || '来源攻击者'}的反击`
        : `${names}分别以【${facts[0].actionName}】反击${facts[0].targetName || '来源攻击者'}`;
    });
    responses.forEach(fact => {
      if (!consumed.has(fact.factId)) summaries.push(fact.summary);
    });
    return unique(summaries).join('；');
  }

  function nestedResponseLead(actionStart = {}) {
    const actorName = text(actionStart?.actorName) || '后续行动者';
    const actionName = text(actionStart?.actionName) || '后续行动';
    const actionRole = text(actionStart?.actionRole).toUpperCase();
    if (actionRole === 'ASSIST') return `${actorName}以【${actionName}】追击时`;
    if (actionRole === 'COUNTER') return `${actorName}以【${actionName}】反击时`;
    if (actionRole === 'REACTION') return `${actorName}以【${actionName}】应对时`;
    return `${actorName}执行【${actionName}】时`;
  }

  function summarizeResponseFacts(responses = [], actionStartsById = new Map(), rootActionId = '') {
    const groups = new Map();
    responses.forEach(fact => {
      const directActionId = text(fact?.sourceActionId || rootActionId);
      if (!groups.has(directActionId)) groups.set(directActionId, []);
      groups.get(directActionId).push(fact);
    });
    return [...groups.entries()].map(([directActionId, facts]) => {
      const summary = summarizeResponseFactGroup(facts);
      const actionStart = directActionId && directActionId !== rootActionId
        ? actionStartsById.get(directActionId)
        : null;
      if (!actionStart || !summary) return summary;
      if (facts.every(fact => fact.eventKind === 'reaction_window')) {
        const names = compactEntityNames(facts.map(fact => fact.actorName));
        const unavailable = facts.every(fact => /不可用/.test(fact.summary));
        return `${nestedResponseLead(actionStart)}，${names}${unavailable ? '未能再次即时应对' : '获得即时应对窗口'}`;
      }
      return `${nestedResponseLead(actionStart)}，${summary}`;
    }).filter(Boolean).join('；');
  }

  function summarizeNestedReactionAction(actionStart = {}, supportingFacts = [], declaration = {}) {
    const actorName = text(actionStart?.actorName) || '应对者';
    const actionName = text(actionStart?.actionName) || '应对动作';
    const sourceActorName = text(declaration?.actorName) || '来源攻击者';
    const summonNames = unique(supportingFacts
      .filter(fact => fact.eventKind === 'summon_create')
      .map(fact => fact.targetName)
      .filter(Boolean));
    const resultSummaries = unique(supportingFacts
      .filter(fact => fact.eventKind !== 'summon_create' && !(['item_consume', 'create', 'item_created'].includes(fact.eventKind) && fact.actorId === actionStart?.actorId))
      .map(fact => text(fact.summary))
      .filter(Boolean))
      .slice(0, 2);
    const base = summonNames.length
      ? `${actorName}以【${actionName}】应对${sourceActorName}的攻势并召唤${compactEntityNames(summonNames)}`
      : `${actorName}以【${actionName}】应对${sourceActorName}的攻势`;
    return resultSummaries.length ? `${base}，${resultSummaries.join('；')}` : base;
  }

  function summarizeImmediateResultFacts(facts = []) {
    const shieldGroups = new Map();
    const hitGroups = new Map();
    facts.filter(fact => fact.eventKind === 'shield_break').forEach(fact => {
      const key = `${fact.targetName}|${fact.actionName}`;
      if (!shieldGroups.has(key)) shieldGroups.set(key, []);
      shieldGroups.get(key).push(fact);
    });
    facts.filter(fact => fact.eventKind === 'hit_result').forEach(fact => {
      const key = `${fact.actorName}|${fact.actionName}|${fact.targetName}`;
      if (!hitGroups.has(key)) hitGroups.set(key, []);
      hitGroups.get(key).push(fact);
    });
    const emittedShieldGroups = new Set();
    const emittedHitGroups = new Set();
    const summaries = [];
    facts.forEach(fact => {
      if (fact.eventKind === 'hit_result') {
        const key = `${fact.actorName}|${fact.actionName}|${fact.targetName}`;
        if (emittedHitGroups.has(key)) return;
        emittedHitGroups.add(key);
        const grouped = hitGroups.get(key) || [fact];
        if (grouped.length === 1) {
          summaries.push(fact.summary);
          return;
        }
        const labels = reportActorTargetLabels({
          eventKind: fact.eventKind,
          actorId: fact.actorId,
          targetIds: fact.targetIds,
          actorSide: fact.actorSide,
          targetSide: fact.targetSide,
        }, fact.actorName, fact.targetName);
        const totalDamage = grouped.reduce((sum, item) => {
          const token = item.numericTokens.find(entry => entry.label === '最终伤害');
          return sum + Math.max(0, number(token?.value, 0));
        }, 0);
        const outcomeCounts = grouped.reduce((counts, item) => {
          const kind = hitOutcomeKind(item);
          counts[kind] = (counts[kind] || 0) + 1;
          return counts;
        }, {});
        const missed = Number(outcomeCounts.MISS || 0);
        const resisted = Number(outcomeCounts.RESISTED || 0);
        const shielded = Number(outcomeCounts.SHIELD || 0);
        const landed = grouped.length - missed - resisted;
        if (totalDamage > 0) {
          summaries.push(`${labels.actor}以【${fact.actionName}】的${grouped.length}段攻势中${landed}段命中${labels.target}，共造成${totalDamage}点伤害${missed ? `，${missed}段落空` : ''}${resisted ? `，${resisted}段被抵抗` : ''}`);
        } else if (landed > 0) {
          const outcomeText = shielded === landed
            ? `${landed}段命中${labels.target}的护盾`
            : shielded > 0
              ? `${landed}段命中${labels.target}，其中${shielded}段有护盾吸收记录`
              : `${landed}段命中${labels.target}`;
          summaries.push(`${labels.actor}以【${fact.actionName}】的${grouped.length}段攻势中${outcomeText}${missed ? `，${missed}段落空` : ''}${resisted ? `，${resisted}段被抵抗` : ''}`);
        } else if (resisted > 0) {
          summaries.push(`${labels.actor}以【${fact.actionName}】的${grouped.length}段攻势中${resisted}段被${labels.target}抵抗${missed ? `，${missed}段落空` : ''}`);
        } else {
          summaries.push(`${labels.actor}以【${fact.actionName}】攻击${labels.target}，${grouped.length}段攻势全部落空`);
        }
        return;
      }
      if (fact.eventKind !== 'shield_break') {
        summaries.push(fact.summary);
        return;
      }
      const key = `${fact.targetName}|${fact.actionName}`;
      if (emittedShieldGroups.has(key)) return;
      emittedShieldGroups.add(key);
      const grouped = shieldGroups.get(key) || [fact];
      const absorbed = grouped.reduce((sum, item) => {
        const token = item.numericTokens.find(entry => entry.label === '护盾损耗');
        return sum + Math.max(0, number(token?.value, 0));
      }, 0);
      const finalRemaining = grouped.reduce((remaining, item) => {
        const token = item.numericTokens.find(entry => entry.label === '剩余护盾');
        return token ? Math.max(0, number(token.value, 0)) : remaining;
      }, 0);
      summaries.push(finalRemaining > 0
        // 按比例算的护盾会带小数，显示取整（擂台连场模拟里出现「剩余594.3157351809084点」被审计拦下）。
        ? `${fact.targetName || fact.actorName}的护盾累计吸收${Math.round(absorbed)}点伤害，剩余${Math.round(finalRemaining)}点`
        : `${fact.targetName || fact.actorName}的护盾累计吸收${Math.round(absorbed)}点伤害后破裂`);
    });
    return unique(summaries).join('；');
  }

  function hitOutcomeKind(fact = {}) {
    if (text(fact?.resultCategory)) return text(fact.resultCategory).toUpperCase();
    const result = text(fact?.resultState).toUpperCase();
    if (/MISS|未命中/.test(result)) return 'MISS';
    if (/抵抗|免疫|RESIST|IMMUNE/.test(result)) return 'RESISTED';
    const damage = number(
      fact?.numericTokens?.find(token => token.label === '最终伤害')?.value,
      NaN,
    );
    const shieldAbsorb = number(
      fact?.numericTokens?.find(token => token.label === '护盾吸收')?.value,
      NaN,
    );
    if (Number.isFinite(damage) && damage > 0) return 'DAMAGE';
    if (Number.isFinite(shieldAbsorb) && shieldAbsorb > 0) return 'SHIELD';
    return 'HIT_NO_DAMAGE';
  }

  function qualifyIndependentEffectSummary(hitFacts = [], continuationFacts = [], summary = '') {
    const normalizedSummary = text(summary);
    if (!normalizedSummary) return '';
    const activeHits = hitFacts.filter(fact => text(fact?.eventKind) === 'hit_result');
    if (!activeHits.length) return normalizedSummary;
    const hitActionIds = new Set(activeHits.flatMap(fact => [
      text(fact?.actionId),
      text(fact?.sourceActionId),
    ]).filter(Boolean));
    const hasIndependentEffect = continuationFacts.some(fact =>
      ['state_apply', 'state_replace'].includes(fact?.eventKind) &&
      (
        hitActionIds.has(text(fact?.actionId)) ||
        hitActionIds.has(text(fact?.sourceActionId))
      )
    );
    if (!hasIndependentEffect) return normalizedSummary;
    /* 原文"附带效果仍按独立检定结算"在讲机制却不给结论，是误导性废话——
       后半句已经写明了效果是否生效，前缀只需交代"附带效果与伤害各自判定"这个前提，
       不能让读者以为检定结果还未知。 */
    const missedCount = activeHits.filter(fact => hitOutcomeKind(fact) === 'MISS').length;
    if (missedCount === activeHits.length) {
      return `伤害未命中，但附带效果与伤害各自判定，因此仍有结果：${normalizedSummary}`;
    }
    if (missedCount > 0) {
      return `部分段数未命中，附带效果与伤害各自判定：${normalizedSummary}`;
    }
    return `附带效果与伤害各自判定：${normalizedSummary}`;
  }

  function buildExchangeTargetGroups({
    declaration = null,
    facts = [],
    responses = [],
    immediateResults = [],
    continuationFacts = [],
    nestedReactionSupportingFacts = [],
    actionStartsById = new Map(),
    directory = new Map(),
  } = {}) {
    const declaredTargetIds = unique(declaration?.targetIds || []);
    const targetEntries = new Map();
    const registerTarget = (targetId, targetName, allowActor = false) => {
      const normalizedId = text(targetId);
      const normalizedName = text(targetName);
      const key = normalizedId || normalizedName;
      if (!key || (!allowActor && key === text(declaration?.actorId)) || targetEntries.has(key)) return;
      const existing = [...targetEntries.values()].find(target =>
        sameEntityReference(
          directory,
          normalizedId,
          normalizedName,
          target.targetId,
          target.targetName,
        )
      );
      if (existing) return;
      targetEntries.set(key, {
        targetId: normalizedId,
        targetName: normalizedName || normalizedId,
      });
    };
    declaredTargetIds.forEach(targetId => {
      const exactTargetFact = facts.find(fact =>
        unique(fact?.targetIds || []).length === 1 &&
        unique(fact?.targetIds || [])[0] === targetId &&
        text(fact?.targetName)
      );
      const actorFact = facts.find(fact =>
        text(fact?.actorId) === text(targetId) &&
        text(fact?.actorName)
      );
      registerTarget(
        targetId,
        exactTargetFact?.targetName || actorFact?.actorName || targetId,
        true,
      );
    });
    facts.forEach(fact => {
      const factTargetIds = unique(fact?.targetIds || []);
      const eventKind = text(fact?.eventKind);
      const actionRole = text(fact?.actionRole).toUpperCase();
      const responseOwnedByActor =
        responseEventKinds.has(eventKind) ||
        ['REACTION', 'COUNTER'].includes(actionRole) ||
        ['summon_create', 'summon_end'].includes(eventKind) &&
        targetEntries.has(text(fact?.actorId)) &&
        text(fact?.actorId) !== text(declaration?.actorId);
      const targetFact =
        factTargetIds.length === 1 &&
        !responseOwnedByActor &&
        [
          'effect_resolved',
          'hit_result',
          'resource_change',
          'shield_create',
          'state_apply',
        ].includes(eventKind);
      if (declaredTargetIds.length && !targetFact) return;
      factTargetIds.forEach(targetId => {
        registerTarget(
          targetId,
          text(fact?.targetName) || (
            text(fact?.actorId) === text(targetId) ? fact?.actorName : targetId
          ),
        );
      });
    });
    if (targetEntries.size <= 1) return [];
    const targetOwnerForFact = fact => {
      const eventKind = text(fact?.eventKind);
      const actionRole = text(fact?.actionRole).toUpperCase();
      const actorIsTarget = [...targetEntries.values()].some(targetEntry =>
        factActorBelongsToTarget(directory, fact, targetEntry)
      );
      const responseOwnedByActor =
        responseEventKinds.has(eventKind) && (eventKind !== 'reaction_window' || actorIsTarget) ||
        ['REACTION', 'COUNTER'].includes(actionRole) &&
          (eventKind !== 'reaction_window' || actorIsTarget) ||
        ['summon_create', 'summon_end'].includes(eventKind) &&
        [...targetEntries.values()].some(targetEntry =>
          factReferenceMatchesTarget(
            directory,
            fact?.actorId,
            fact?.actorName,
            targetEntry.targetId,
            targetEntry.targetName,
          )
        ) &&
        text(fact?.actorId) !== text(declaration?.actorId);
      const directOwners = [...targetEntries.values()].filter(targetEntry =>
        responseOwnedByActor
          ? factActorBelongsToTarget(directory, fact, targetEntry)
          : factDirectlyBelongsToTarget(fact, targetEntry)
      );
      const fallbackOwners = responseOwnedByActor
        ? [...targetEntries.values()].filter(targetEntry =>
            factActorBelongsToTarget(directory, fact, targetEntry)
          )
        : [...targetEntries.values()].filter(targetEntry =>
            factBelongsToTarget(directory, fact, targetEntry)
          );
      const owners = directOwners.length ? directOwners : fallbackOwners;
      return owners.length === 1 ? owners[0] : null;
    };

    return [...targetEntries.values()].map(target => {
      const targetResponses = responses.filter(fact => targetOwnerForFact(fact) === target);
      const targetResults = immediateResults.filter(fact => targetOwnerForFact(fact) === target);
      const targetContinuations = uniqueBy(
        [...continuationFacts, ...nestedReactionSupportingFacts]
          .filter(fact => targetOwnerForFact(fact) === target),
        fact => fact.factId,
      );
      const targetHitFacts = targetResults.filter(fact =>
        fact?.eventKind === 'hit_result' &&
        text(fact?.actionRole).toUpperCase() === 'ACTIVE' &&
        factBelongsToDirectAction(fact, declaration?.actionId)
      );
      const responseSummary = summarizeResponseFacts(
        targetResponses,
        actionStartsById,
        declaration?.actionId,
      );
      const resultSummary = summarizeImmediateResultFacts(targetResults);
      const continuationSummary = qualifyIndependentEffectSummary(
        targetHitFacts,
        targetContinuations,
        unique(targetContinuations.map(fact => fact.summary)).join('；'),
      );
      const factIds = unique([
        ...targetResponses.map(fact => fact.factId),
        ...targetResults.map(fact => fact.factId),
        ...targetContinuations.map(fact => fact.factId),
      ]);
      return {
        targetId: target.targetId,
        targetName: target.targetName,
        factIds,
        responseFactIds: unique(targetResponses.map(fact => fact.factId)),
        resultFactIds: unique(targetResults.map(fact => fact.factId)),
        continuationFactIds: unique(targetContinuations.map(fact => fact.factId)),
        responseSummary,
        resultSummary,
        continuationSummary,
        text: [
          responseSummary ? `应对：${responseSummary}` : '',
          resultSummary ? `结果：${resultSummary}` : '',
          continuationSummary ? `后续：${continuationSummary}` : '',
        ].filter(Boolean).join('。'),
      };
    }).filter(group =>
      Array.isArray(group?.factIds) &&
      group.factIds.length > 0 &&
      text(group?.text),
    );
  }

  function exchangePresentation(exchange = {}, factsById = new Map(), directory = new Map()) {
    const facts = exchange.factIds.map(factId => factsById.get(factId)).filter(Boolean);
    const declaration = facts.find(fact => ['action_start', 'charge_start'].includes(fact.eventKind)) || facts[0] || null;
    const actionStartsById = new Map(facts
      .filter(fact => ['action_start', 'charge_start'].includes(fact.eventKind) && fact.actionId)
      .map(fact => [fact.actionId, fact]));
    const nestedReactionStarts = facts.filter(fact =>
      ['action_start', 'charge_start'].includes(fact.eventKind) &&
      fact.factId !== declaration?.factId &&
      text(fact.actionRole).toUpperCase() === 'REACTION'
    );
    const nestedReactionSupportingFactIds = new Set();
    const nestedReactionSummaries = nestedReactionStarts.map(actionStart => {
      const supportingFacts = facts.filter(fact =>
        fact.sourceActionId === actionStart.actionId &&
        [
          'summon_create',
          'hit_result',
          'shield_create',
          'resource_change',
          'state_apply',
          'state_replace',
          'state_remove',
          'state_expire',
          'item_consume', 'create', 'item_created', // 应对时用掉、做出的物品（应对是一段时间，用户 2026-12-29）：归在应对那句里
        ].includes(fact.eventKind)
      );
      supportingFacts.forEach(fact => nestedReactionSupportingFactIds.add(fact.factId));
      return summarizeNestedReactionAction(actionStart, supportingFacts, declaration);
    });
    const responses = facts.filter(fact => responseEventKinds.has(fact.eventKind));
    const rawResultFacts = facts.filter(fact =>
      fact.factId !== declaration?.factId &&
      !['action_start', 'charge_start', 'round_summary'].includes(fact.eventKind) &&
      !responseEventKinds.has(fact.eventKind) &&
      !nestedReactionSupportingFactIds.has(fact.factId) &&
      fact.eventKind !== 'action_cost'
    );
    const resultFacts = rawResultFacts.filter(fact => !(
      ['lost_opportunity', 'action_cancelled', 'blocked_action'].includes(text(fact?.eventKind)) &&
      text(fact?.actionRole).toUpperCase() === 'REACTION'
    ));
    const continuationFacts = resultFacts.filter(fact =>
      ['state_apply', 'state_replace', 'state_remove', 'state_expire', 'summon_create', 'summon_end', 'lost_opportunity', 'action_cancelled', 'charge_interrupt', 'schedule_descriptor'].includes(fact.eventKind)
    );
    const immediateResults = resultFacts.filter(fact => !continuationFacts.includes(fact));
    const creationFact = facts.find(fact => ['create', 'item_created'].includes(fact.eventKind) && !['REACTION', 'COUNTER'].includes(text(fact.actionRole).toUpperCase()));
    const consumptionFact = facts.find(fact => ['item_consume', 'item_used'].includes(fact.eventKind) && !['REACTION', 'COUNTER'].includes(text(fact.actionRole).toUpperCase()));
    const actionSummary = creationFact
      ? `${declaration?.actorName || creationFact.actorName}制作【${creationFact.actionName || creationFact.meta?.createdName || '物品'}】`
      : consumptionFact
        ? `${declaration?.actorName || consumptionFact.actorName}使用【${consumptionFact.actionName || consumptionFact.meta?.itemName || '物品'}】${consumptionFact.targetName && consumptionFact.targetName !== consumptionFact.actorName ? `指向${consumptionFact.targetName}` : ''}`
        : declaration?.summary || facts[0]?.summary || '行动已记录';
    let responseSummary = unique([
      ...nestedReactionSummaries,
      summarizeResponseFacts(responses, actionStartsById, declaration?.actionId),
    ]).filter(Boolean).join('；');
    const resultSummary = summarizeImmediateResultFacts(immediateResults);
    const rootHitFacts = facts.filter(fact =>
      fact.eventKind === 'hit_result' &&
      text(fact.actionRole).toUpperCase() === 'ACTIVE' &&
      factBelongsToDirectAction(fact, declaration?.actionId)
    );
    const allRootHitsMissed = rootHitFacts.length > 0 &&
      rootHitFacts.every(fact => /未命中|落点偏离/.test(text(fact.summary)));
    if (allRootHitsMissed) {
      responseSummary = responseSummary.replace(
        /，将本次伤害压至\d+(?:\.\d+)?%/g,
        '，防御姿态已建立但未参与伤害结算',
      );
      if (/尝试闪避.+未能直接避开/.test(responseSummary)) {
        responseSummary = `${responseSummary}；闪避检定未成功，但随后攻击命中检定仍未通过，攻击本身仍未命中`;
      }
    }
    const continuationSummary = qualifyIndependentEffectSummary(
      rootHitFacts,
      continuationFacts,
      unique(continuationFacts.map(fact => fact.summary)).join('；'),
    );
    const targetGroups = buildExchangeTargetGroups({
      declaration,
      facts,
      responses,
      immediateResults,
      continuationFacts,
      nestedReactionSupportingFacts: facts.filter(fact => nestedReactionSupportingFactIds.has(fact.factId)),
      actionStartsById,
      directory,
    });
    const targetGroupFactIds = unique(targetGroups.flatMap(group => group.factIds || []));
    const sharedFactIds = unique(
      facts
        .filter(fact =>
          !['action_start', 'charge_start', 'round_summary', 'action_cost'].includes(text(fact?.eventKind)) &&
          !targetGroupFactIds.includes(fact.factId) &&
          (
            (Array.isArray(fact?.targetIds) && fact.targetIds.length > 1) ||
            targetGroups.length > 1
          ),
        )
        .map(fact => fact.factId),
    );
    const declaredTargetNames = declaration?.targetIds?.length
      ? declaration.targetIds.map(targetId => publicEntityName(directory, targetId, targetId))
      : [declaration?.targetName];
    return {
      ...exchange,
      actorId: declaration?.actorId || exchange.actorId,
      actorName: declaration?.actorName || exchange.actorName,
      targetIds: declaration?.targetIds?.length ? [...declaration.targetIds] : [...exchange.targetIds],
      targetNames: unique(declaredTargetNames),
      action: {
        name: declaration?.actionName || exchange.action?.name || '行动',
        role: declaration?.actionRole || exchange.action?.role || 'ACTIVE',
        summary: actionSummary,
      },
      responseFactIds: unique([
        ...nestedReactionStarts.map(fact => fact.factId),
        ...nestedReactionSupportingFactIds,
        ...responses.map(fact => fact.factId),
      ]),
      resultFactIds: immediateResults.map(fact => fact.factId),
      continuationFactIds: continuationFacts.map(fact => fact.factId),
      targetGroups,
      targetGroupFactIds,
      sharedFactIds,
      responseSummary,
      resultSummary,
      continuationSummary,
      text: [
        actionSummary,
        responseSummary ? `应对：${responseSummary}` : '',
        // 结果与动作本身同一句（「X提议罢手。结果：X提议罢手」）时不重复（T26 第 2 批）。
        resultSummary && resultSummary !== actionSummary ? `结果：${resultSummary}` : '',
        continuationSummary ? `后续：${continuationSummary}` : '',
      ].filter(Boolean).join('。'),
    };
  }


  /*
   * 因果链（A 层主轴）
   *
   * 一个链节点 = 一次行动的完整因果：
   *   局面(context) → 决策(decision) → 机制结算(settlement) → 对账(reconciliation)
   * 交锋分组沿用 build() 已有并已被 auditProjection 校验过的 exchange 划分，不重造；
   * 决策匹配沿用 findDecisionAnchor。本函数只负责把这些既有部件按因果顺序串成一条链，
   * 并补上原先完全缺失的两块：决策发生时的局面，和事后的预测/实际对账。
   */
  /*
   * 结算步骤：把一次行动内部的事实还原成有序因果序列。
   *
   * 原先 responseSummary / resultSummary / continuationSummary 三个字符串各自用 `；` 把事实拼平，
   * 时序与因果全部丢失——"王金玺命中谢邂160点；谢邂命中王金玺275点"读起来像对攻，
   * 实际是「王金玺攻击 → 谢邂防御 → 反击机会成立 → 谢邂反击」。
   * ledger 里有 sequence 全序和 sourceActionId 因果边，这里按它们重建顺序，
   * 并标出每一步由谁做出，让"谁在回应谁"从结构上就能读出来。
   */
  const settlementStepRoles = Object.freeze({
    action_start: 'DECLARE',
    charge_start: 'DECLARE',
    charge_progress: 'DECLARE',
    action_cost: 'COST',
    reaction_window: 'WINDOW',
    counter_window: 'WINDOW',
    defend: 'RESPOND',
    dodge: 'RESPOND',
    guard: 'RESPOND',
    counter: 'COUNTER',
    hit_result: 'HIT',
    state_apply: 'EFFECT',
    state_replace: 'EFFECT',
    shield_create: 'EFFECT',
    shield_break: 'EFFECT',
    summon_create: 'EFFECT',
    resource_change: 'EFFECT',
    effect_resolved: 'EFFECT',
    ring_burst: 'EFFECT',
    schedule_descriptor: 'CONTINUE',
    snapshot_restore: 'EFFECT',
    item_consume: 'EFFECT',
    create: 'EFFECT',
    charge_interrupt: 'CONTINUE',
    blocked_action: 'CONTINUE',
    lost_opportunity: 'CONTINUE',
    state_remove: 'CONTINUE',
    state_expire: 'CONTINUE',
    summon_end: 'CONTINUE',
    target_fail: 'CONTINUE',
  });

  /*
   * 玩家版措辞。
   *
   * 与 AI 版的取舍方向相反：AI 版要精确到基数、概率、折减分解，越无歧义越好；
   * 玩家版要回答"这对我意味着什么"，术语（窗口、判定、姿态系数）一律不出现，
   * 比例换成能直接感知的说法，并且只保留玩家关心的量。
   * 任何一句玩家版都必须能对回同一条事实，不允许为了顺口而增删事实。
   */
  function ratioWords(ratio) {
    const percent = Math.round(number(ratio, 0) * 100);
    if (percent >= 70) return '大部分';
    if (percent >= 45) return '大约一半';
    if (percent >= 25) return '一部分';
    if (percent > 0) return '一小部分';
    return '';
  }

  function playerStepText(rawEvent = {}, fact = {}) {
    const kind = text(rawEvent?.eventKind);
    const meta = rawMeta(rawEvent);
    const rawActor = text(fact?.actorName);
    const rawTarget = text(fact?.targetName);
    const { actor, target } = reportActorTargetLabels(rawEvent, rawActor, rawTarget);
    const action = text(fact?.actionName);
    const sideEffectSummary = summarizeSideEffectEvent(rawEvent);
    if (sideEffectSummary) return text(fact?.summary) || sideEffectSummary;
    if (text(rawEvent?.actionType) === 'control_opportunity') {
      const controlWindow = runtime.describeControlWindowChange(rawEvent, target || actor, playerStateDescription(rawEvent, new Map()));
      if (controlWindow) return controlWindow.summary;
    }

    if (kind === 'defend' || kind === 'guard') {
      const multiplier = number(meta?.damageMultiplier, NaN);
      const words = Number.isFinite(multiplier) ? ratioWords(1 - multiplier) : '';
      return target && target !== actor
        ? `${actor}架住了${target}的攻击${words ? `，能挡下${words}伤害` : ''}`
        : `${actor}摆出防御架势${words ? `，能挡下${words}伤害` : ''}`;
    }
    if (kind === 'counter_window') {
      const opened = !/FAILURE|missed/i.test(text(rawEvent?.resultState || rawEvent?.result));
      return opened ? `${actor}抓住了反击的机会` : `${actor}没能抓住反击机会`;
    }
    if (kind === 'reaction_window') {
      return /FAILURE|unavailable/i.test(text(rawEvent?.resultState || rawEvent?.result))
        ? `${actor}来不及做出反应`
        : `${actor}还来得及做出反应`;
    }
    if (kind === 'hit_result') {
      if (rawEvent?.ruleCode === 'RULE_DEFENSE_BLOCK_CONSUMED') return `${target}的免伤效果挡住了${actor}这一击，消耗1次免伤，没有扣血`;
      const deathSave = deathSaveText(rawEvent);
      const applied = number(rawEvent?.appliedDamage ?? meta?.appliedDamage, 0);
      if (applied > 0) {
        const defenseMultiplier = typeof meta?.defenseMultiplier === 'number' ? meta.defenseMultiplier : NaN;
        const absorbed = number(meta?.shieldAbsorb, 0);
        const 备注 = [];
        if (Number.isFinite(defenseMultiplier) && defenseMultiplier >= 0 && defenseMultiplier < 1) {
          备注.push('防护效果降低了这一击的威力');
        }
        if (absorbed > 0) 备注.push(`护盾替他挡下${Math.round(absorbed)}点`);
        if (meta?.intentLethalPrevented === true) 备注.push('非致命限制保留了目标生命');
        if (deathSave) 备注.push(deathSave);
        return `${actor}打中${target}，扣掉${applied}点生命`
          + (备注.length ? `（${备注.join('，')}）` : '');
      }
      if (/miss/i.test(text(rawEvent?.result))) {
        return text(rawEvent?.primaryOutcome || meta?.primaryOutcome) === 'dodged'
          ? `${target}闪开了${actor}的攻击`
          : `${actor}没有打中${target}`;
      }
      if (deathSave) return `${actor}打中了${target}，${target}${deathSave}`;
      if (meta?.intentLethalPrevented === true) return `${actor}打中了${target}，${number(meta?.shieldAbsorb, 0) > 0 ? `护盾挡下${Math.round(number(meta.shieldAbsorb, 0))}点，` : ''}非致命限制阻止继续扣血`;
      if (absorbedShieldOnly(meta)) return `${actor}打中了${target}，但被护盾全部挡下`;
      return `${actor}打中了${target}，却没造成实质伤害`;
    }
    if (kind === 'action_cost') {
      const amount = Math.abs(number(meta?.amount ?? meta?.delta, 0));
      const resource = text(meta?.resource) || '资源';
      if (!amount) return '';
      return `${actor}为【${action}】支付${amount}点${resource}`;
    }
    if (kind === 'resource_change') return resourceChangeSummary(rawEvent);
    if (kind === 'charge_start' || kind === 'charge_progress') {
      const remaining = number(meta?.remainingOpportunityCount, NaN);
      return Number.isFinite(remaining) && remaining > 0
        ? `${actor}正在蓄力【${action}】，还要等${remaining}次行动机会`
        : `${actor}正在蓄力【${action}】`;
    }
    if (kind === 'charge_interrupt') return chargeInterruptText(rawEvent, actor, action);
    if (kind === 'lost_opportunity' || kind === 'blocked_action') {
      const reasonCode = text(
        meta?.reasonCode ||
        meta?.reason ||
        rawEvent?.ruleCode,
      ).toUpperCase();
      if (reasonCode === 'REACTION_NO_EFFECTIVE_ACTION') {
        return `${actor}找不到有效的即时应对，只能放弃这次反应`;
      }
      if (reasonCode === 'BATTLE_TERMINAL') {
        return `${actor}还没来得及行动，战斗就已结束`;
      }
      return `${actor}这次没能行动`;
    }

    if (kind === 'action_start' || kind === 'pass') {
      const actionType = text(rawEvent?.actionType).toUpperCase();
      const actionRole = text(rawEvent?.actionRole).toUpperCase();
      if (actionType === 'PASS_OPPORTUNITY') {
        return ['REACTION', 'COUNTER'].includes(actionRole)
          ? `${actor}没有采取额外应对`
          : `${actor}主动让过这次行动机会`;
      }
      if (actionType === 'FEINT') return feintConcealed(text(rawEvent?.actorId)) ? `${actor}摆出蓄力的架势` : `${actor}佯装蓄力`;
      if (actionType === 'TRUCE') return `${actor}提议罢手`;
      if (actionType === 'WITHDRAW') return `${actor}想要离场`;
      if (['DEFEND', 'EVADE', 'OBSERVE'].includes(actionType) || !target || target === actor) {
        return `${actor}摆开【${action}】的架势`;
      }
      const targetCount = rawEventTargets(rawEvent).length;
      return targetCount > 1
        ? `${actor}朝${targetCount}个目标放出【${action}】`
        : `${actor}朝${target}使出【${action}】`;
    }

    if (rawEvent?.ruleCode === 'MECHANISM_GRANT_USE_CONSUMED') {
      return runtime.describeGrantedStateUse(rawEvent, target || actor, playerSafeText(meta?.before?.来源技能 || meta?.grantSourceActionName || playerStateDescription(rawEvent, new Map()) || '授予效果', new Map())).summary;
    }
    if (rawEvent?.ruleCode === 'MECHANISM_GRANT_EXPIRED') {
      return runtime.describeGrantedStateExpiry(rawEvent, target || actor, action || '授予效果').summary;
    }
    if (['SOUL_EXHAUSTED', 'SOUL_EXHAUST_LIFTED', 'INJURY', 'INJURY_HEAL'].includes(text(rawEvent?.ruleCode)) && text(meta?.reasonText)) return text(meta.reasonText);
    if (kind === 'state_apply' && meta?.leftBattle === true && text(meta?.reasonText)) return text(meta.reasonText);
    if (kind === 'state_apply' || kind === 'state_replace') {
      const outcome = resultLabel(rawEvent);
      const receiver = target || actor;
      const state = playerStateDescription(rawEvent, new Map()) || '某种状态';
      const dur = number(rawEvent?.duration ?? meta?.duration, 0);
      if (['失败', '被抵抗', '免疫', '已阻断', '未产生效果'].includes(outcome)) {
        return `【${state}】未在${receiver}身上生效（${outcome}）`;
      }
      if (rejectedStateApplication(rawEvent)) {
        return `${receiver}的【${state}】生效结果未记录，无法确认是否生效`;
      }
      if (kind === 'state_replace') {
        return `${receiver}的【${state}】被更新${dur > 0 ? `，可持续${displayNumber(dur)}回合` : ''}`;
      }
      return `${receiver}${stateApplicationText(rawEvent, state)}${dur > 0 ? `，持续${displayNumber(dur)}回合` : ''}`;
    }
    if (kind === 'ring_burst') return `${actor}发动炸环`;
    if (kind === 'schedule_descriptor') return `${actor}留下了后续生效的效果`;
    if (kind === 'snapshot_restore') return `${target || actor}的战斗状态被回溯`;

    if (kind === 'counter') {
      return /declined|放弃/i.test(`${rawEvent?.result} ${fact?.summary}`)
        ? `${actor}放弃了还手的机会`
        : `${actor}立刻还手`;
    }

    if (kind === 'effect_resolved') {
      /* 这一类承载了十几种"预演直接落地"的原型，AI 版会精确到属性数值与百分比
         （如"敏捷由1375变为1228.4"）。玩家只需要知道方向和对象。 */
      const detail = meta?.effectDetail && typeof meta.effectDetail === 'object' ? meta.effectDetail : {};
      const receiver = target || actor;
      const dur = number(detail?.duration ?? meta?.duration, 0);
      const 时长 = dur > 0 ? `，持续${dur}回合` : '';
      const attribute = text(detail?.attribute);
      if (attribute) {
        const evidence = meta?.evidence && typeof meta.evidence === 'object' ? meta.evidence : {};
        const before = number(evidence?.current, NaN);
        const after = number(evidence?.next, NaN);
        const 方向 = Number.isFinite(before) && Number.isFinite(after)
          ? (after < before ? '被削弱' : after > before ? '被增强' : '发生变化')
          : '发生变化';
        return `${receiver}的${attribute}${方向}了${时长}`;
      }
      if (text(detail?.check)) return `${receiver}接下来的${text(detail.check)}判定变得更难${时长}`;
      if (text(detail?.settlement)) return `${receiver}接下来的${text(detail.settlement)}结算被改变${时长}`;
      if (text(detail?.resource)) return `${receiver}的${text(detail.resource)}发生了变化${时长}`;
      return '';
    }
    return '';
  }

  function absorbedShieldOnly(meta = {}) {
    return number(meta?.shieldAbsorb, 0) > 0;
  }

  function buildSettlementSteps(exchange = {}, factsById = new Map(), rawEventOf = () => null) {
    const declarationFactIds = new Set();
    const rows = (Array.isArray(exchange?.factIds) ? exchange.factIds : [])
      .map(factId => ({ fact: factsById.get(text(factId)), raw: rawEventOf(factId) }))
      .filter(entry => entry.fact && entry.raw);

    rows.forEach(entry => {
      if (['action_start', 'charge_start'].includes(text(entry.raw?.eventKind))) {
        declarationFactIds.add(text(entry.raw?.actionId));
      }
    });

    const visibleRows = rows
      .filter(entry => {
        const kind = text(entry.raw?.eventKind);
        /* action_cost 是 auditOnly 审计事件，真正扣减写在同 actionId 的 resource_change，
           两条都叙述会变成同一笔消耗说两遍。 */
        if (kind === 'action_cost') return false;
        /* complete 只是动作收尾标记，同一动作已有声明步骤时它不带新信息，
           留着会出现"采取【让过行动】"后面紧跟"使出【让过行动】"的重复叙述。 */
        if (kind === 'complete' && declarationFactIds.has(text(entry.raw?.actionId))) return false;
        /* pass 与它的 action_start 描述的是同一次"让过行动"，
           两条都留会输出"古月采取【让过行动】"紧跟"古月使出【让过行动】"。 */
        if (kind === 'pass' && declarationFactIds.has(text(entry.raw?.actionId))) return false;
        if (kind === 'round_summary') return false;
        /* 反击动作本身已经由它自己的 action_start + hit_result 完整叙述，
           counter 事件再说一遍"以【X】反击Y"就成了重复。
           但"放弃反击"没有其他事实承载，必须保留。 */
        if (kind === 'counter' && !/declined|放弃/i.test(`${entry.raw?.result} ${entry.fact?.summary}`)) return false;
        return true;
      })
      .sort((left, right) =>
        number(left.raw?.sequence, 0) - number(right.raw?.sequence, 0) ||
        text(left.fact?.factId).localeCompare(text(right.fact?.factId))
      );
    const hitRowsByActionTarget = new Map();
    visibleRows.forEach(entry => {
      if (text(entry.raw?.eventKind) !== 'hit_result') return;
      const key = [entry.raw?.actionId, entry.fact?.actorId, entry.fact?.targetName].map(text).join('|');
      const group = hitRowsByActionTarget.get(key) || [];
      group.push(entry);
      hitRowsByActionTarget.set(key, group);
    });

    return visibleRows
      .map(entry => {
        const key = [entry.raw?.actionId, entry.fact?.actorId, entry.fact?.targetName].map(text).join('|');
        const hitRows = hitRowsByActionTarget.get(key) || [];
        const segmentPrefix = text(entry.raw?.eventKind) === 'hit_result' && hitRows.length > 1
          ? `第${hitRows.indexOf(entry) + 1}段：`
          : '';
        return {
          factId: text(entry.fact.factId),
          sequence: number(entry.raw?.sequence, 0),
          eventKind: text(entry.raw?.eventKind),
          stepRole: settlementStepRoles[text(entry.raw?.eventKind)] || 'OTHER',
          actorId: text(entry.fact.actorId),
          actorName: text(entry.fact.actorName),
          targetName: text(entry.fact.targetName),
          /* ledger 里的真实因果边：这一步挂在哪次行动下、由哪次行动引发。
             叙述的因果连接词必须用它，不能靠"上一步是不是发起方"猜。 */
          actionId: text(entry.raw?.actionId),
          sourceActionId: text(entry.raw?.sourceActionId),
          /* 这一步是不是由交锋发起者以外的人做出的——反击、格挡、闪避都靠它识别，
             渲染时据此加"对此"之类的回应连接词，而不是让读者自己猜谁在回应谁。
             必须比 actorId 而不是显示名：同名单位（尤其召唤物）会让名字比较误判归属。 */
          byResponder: text(entry.fact.actorId) !== text(exchange?.actorId),
          text: segmentPrefix + text(entry.fact.summary),
          /* 玩家版没有覆盖到的事件类型回落到 AI 版，宁可稍显生硬也不能凭空造句。 */
          playerText: segmentPrefix + concealFeintName(playerStepText(entry.raw, entry.fact) || text(entry.fact.summary), entry.raw),
          numericTokens: Array.isArray(entry.fact.numericTokens) ? entry.fact.numericTokens : [],
        };
      })
      .filter(step => step.text);
  }

  function decisionKindOf(decision = {}) {
    const selected = decision?.selected || {};
    if (decision?.lostOpportunity?.reasonCode) return 'LOST_OPPORTUNITY';
    if (selected?.playerLocked === true ||
      text(selected?.selectionMode).toUpperCase() === 'PLAYER_LOCKED') return 'PLAYER_LOCKED';
    if (selected?.forcedAction === true) return 'FORCED';
    if (selected?.counterDeclineFallback === true) return 'DECLINED';
    return 'CHOICE';
  }

  /* 出招记录的依据（T26 第 3 批，factRefs）：这一手落点之前、已经发生的机制事实里，和这一手相关的那几条（每类最近一条）。
     - 交手约定：本场有就引（约定管着双方能怎么出手）；
     - 赌约进度 / 破防判定：出手方或目标是这名行动者的；
     - 罢手：本回合或上一回合的提议、回应；
     - 佯装：对手摆出、还没收回的佯装（本回合或上一回合）；
     - 冥想：对手本回合坐下、还没被打断的冥想。
     只在战报里算（不回写决策、不进存档），先后按账本顺序。 */
  function decisionFactRefs(decision = {}, anchorLedgerIndex = -1, mechanicRows = [], directory = new Map()) {
    if (!(anchorLedgerIndex >= 0) || !mechanicRows.length) return [];
    const actorId = text(decision?.actorId);
    const actorSide = text(entityEntry(directory, actorId)?.side);
    const round = number(decision?.round, 0);
    const opponent = id => {
      const side = text(entityEntry(directory, id)?.side);
      return !!side && !!actorSide && side !== actorSide;
    };
    const before = mechanicRows.filter(row => row.index < anchorLedgerIndex);
    const latest = predicate => [...before].reverse().find(predicate) || null;
    const picks = [
      latest(row => row.kind === 'ENGAGEMENT_TERMS'),
      latest(row => row.kind === 'OBJECTIVE_PROGRESS' && row.subjectIds.includes(actorId)),
      latest(row => row.kind === 'GUARD_BREAK' && row.subjectIds.includes(actorId)),
      latest(row => row.kind === 'TRUCE' && row.round >= round - 1),
    ];
    const feint = latest(row => row.kind === 'FEINT' && row.round >= round - 1 && opponent(row.subjectIds[0]));
    if (feint?.phase === 'declared') picks.push(feint);
    const meditation = latest(row => row.kind === 'MEDITATION' && row.round === round && opponent(row.subjectIds[0]) && ['started', 'interrupted'].includes(row.phase));
    if (meditation?.phase === 'started') picks.push(meditation);
    return unique(picks.filter(Boolean).map(row => row.factId));
  }

  function buildNarrativeChain(input = {}) {
    const {
      draft = {},
      exchanges = [],
      factsById = new Map(),
      directory = new Map(),
      sourceEventsByFactId = new Map(),
      ledger = [],
      remainingHpById = new Map(),
      hpMaxById = new Map(),
      battleOver = false,
      decisionRefs = new Map(),
    } = input;

    const decisions = Array.isArray(draft?.decisionAudit) ? draft.decisionAudit : [];
    const ledgerIndexById = new Map((Array.isArray(ledger) ? ledger : []).map((event, index) => [text(event?.eventId), index]));
    const mechanicRows = [...factsById.values()].filter(fact => fact?.mechanic && typeof fact.mechanic === 'object').map(fact => ({
      factId: fact.factId, kind: text(fact.mechanic.kind), phase: text(fact.mechanic.phase), round: number(fact.round, 0),
      subjectIds: (fact.mechanic.subjectIds || []).map(text), index: number(ledgerIndexById.get(text(fact.factId)), -1),
    })).filter(row => row.index >= 0).sort((left, right) => left.index - right.index);
    const claimedFactIds = new Set();
    const matchedByExchangeId = new Map();
    decisions.forEach(decision => {
      const matched = findDecisionAnchor(
        decision,
        exchanges,
        factsById,
        directory,
        claimedFactIds,
        sourceEventsByFactId,
      );
      if (!matched?.exchange) return;
      const refs = decisionFactRefs(decision, number(ledgerIndexById.get(text(matched.anchor?.factId)), -1), mechanicRows, directory);
      decisionRefs.set(decision, refs);
      const key = text(matched.exchange.exchangeId);
      if (!matchedByExchangeId.has(key)) matchedByExchangeId.set(key, []);
      matchedByExchangeId.get(key).push({ decision, anchor: matched.anchor });
    });

    const rawEventOf = factId => sourceEventsByFactId.get(text(factId)) || null;

    return exchanges.map(exchange => {
      const exchangeFactIds = Array.isArray(exchange?.factIds) ? exchange.factIds : [];
      const rawEvents = exchangeFactIds.map(rawEventOf).filter(Boolean);
      const anchorSequence = rawEvents.reduce(
        (lowest, event) => Math.min(lowest, number(event?.sequence, Number.MAX_SAFE_INTEGER)),
        Number.MAX_SAFE_INTEGER,
      );

      const attached = matchedByExchangeId.get(text(exchange.exchangeId)) || [];
      /* 一次交锋内可能挂多个决策（主动 + 对方的反应/反击）。主决策是与交锋行动者一致的那个，
         但其余决策同样是真实发生过的判断，不能丢——反应窗口放弃、反击拒绝这类决策
         恰恰是链路诊断里最值得看的部分。 */
      const orderedDecisions = [...attached].sort((left, right) => {
        const leftPrimary = text(left.decision?.actorId) === text(exchange?.actorId) ? 0 : 1;
        const rightPrimary = text(right.decision?.actorId) === text(exchange?.actorId) ? 0 : 1;
        return leftPrimary - rightPrimary;
      });
      const primary = orderedDecisions[0] || null;

      const decisions = orderedDecisions.map(item => ({
        actorId: publicEntityId(directory, item.decision?.actorId),
        actorName: publicEntityName(directory, item.decision?.actorId, item.decision?.actorId),
        isPrimary: item === primary,
        kind: decisionKindOf(item.decision),
        /* 只供本次构建内部按决策归属事实；projectNarrativeChainForVisibility 会丢弃这些字段。 */
        anchorFactId: text(item.anchor?.factId),
        anchorEventKind: text(rawEventOf(item.anchor?.factId)?.eventKind || item.anchor?.eventKind),
        anchorActionId: text(rawEventOf(item.anchor?.factId)?.actionId || item.anchor?.actionId),
        anchorSourceActionId: text(
          rawEventOf(item.anchor?.factId)?.sourceActionId || item.anchor?.sourceActionId,
        ),
        trace: (() => {
          const trace = adaptDecisionTrace(item.decision, directory);
          if (trace?.reasonRecord) trace.reasonRecord = { ...trace.reasonRecord, factRefs: decisionRefs.get(item.decision) || [] };
          return trace;
        })(),
        lostOpportunityReason: item.decision?.lostOpportunity?.reasonCode
          ? playerSafeText(
              item.decision.lostOpportunity.reasonText || item.decision.lostOpportunity.reasonCode,
              directory,
            )
          : '',
      }));

      const decisionTrace = decisions[0]?.trace || null;

      /* 局面必须是"决策发生之前"的世界，所以以本次交锋最早一条事实的 sequence 为界。 */
      const context = buildThreatContext(ledger, {
        directory,
        upToSequence: anchorSequence,
        observerId: text(primary?.decision?.actorId || exchange?.actorId),
      });

      /* 持续效果在本回合末乃至之后的回合才结算，作用域要放宽到"本回合起的所有 tick"。 */
      const deferredEvents = (Array.isArray(ledger) ? ledger : []).filter(event =>
        text(event?.eventKind) === 'state_tick' &&
        number(event?.round, 0) >= number(exchange?.round, 0)
      );
      // 推演对账（reconcileRace）：选中那手的推演对实际，单独一栏，不进即时结算的对账计数。
      const raceReconciliation = primary?.decision ? reconcileRace(primary.decision, ledger, { directory, hpMaxById, battleOver }) : [];
      const reconciliation = primary?.decision
        ? reconcileDecision(primary.decision, rawEvents, {
            directory,
            remainingHpById,
            deferredEvents,
            ledgerEvents: ledger,
            exchangeRound: exchange?.round,
          })
        : [];

      return {
        chainId: text(exchange.exchangeId),
        round: number(exchange?.round, 0),
        sequence: anchorSequence === Number.MAX_SAFE_INTEGER ? 0 : anchorSequence,
        actorId: text(exchange?.actorId),
        actorName: text(exchange?.actorName),
        action: {
          /* 动作名可能是 PASS_OPPORTUNITY 这类原始枚举，必须映射成中文再出现在战报里。 */
          name: text(actionKindLabels[text(exchange?.action?.name)] || exchange?.action?.name),
          role: text(exchange?.action?.role),
        },
        targetNames: unique(exchange?.targetNames || []),
        context,
        decisionKind: decisions[0]?.kind || 'NONE',
        decision: decisionTrace,
        decisions,
        lostOpportunityReason: text(decisions[0]?.lostOpportunityReason),
        settlement: {
          declarationSummary: text(exchange?.action?.summary),
          /* 有序因果步骤取代原先三条 `；` 拼接的摘要串。 */
          steps: buildSettlementSteps(exchange, factsById, rawEventOf),
        },
        targetGroups: Array.isArray(exchange?.targetGroups) ? exchange.targetGroups : [],
        reconciliation,
        reconciliationSummary: summarizeReconciliation(reconciliation),
        raceReconciliation,
        factIds: [...exchangeFactIds],
      };
    }).sort((left, right) =>
      left.round - right.round ||
      left.sequence - right.sequence ||
      text(left.chainId).localeCompare(text(right.chainId))
    );
  }

  /* 一行战果：同时用于楼层留存（玩家可读、不污染上下文）与 AI 战报的抬头。
     终局必须用人话，不能把 winner 的原始枚举值直接抛出去。 */
  function buildBattleHeadline(input = {}) {
    const sides = input?.sides || {};
    const playerNames = (Array.isArray(sides?.player) ? sides.player : []).map(unit => text(unit?.name)).filter(Boolean);
    const enemyNames = (Array.isArray(sides?.enemy) ? sides.enemy : []).map(unit => text(unit?.name)).filter(Boolean);
    const outcome = [terminalText(input?.terminalResult || {}), terminalConditionText(input?.terminalResult || {})]
      .map(text)
      .filter(Boolean)
      .join('：');
    return [
      playerNames.length && enemyNames.length ? `${playerNames.join('、')} vs ${enemyNames.join('、')}` : '',
      `${Math.max(0, number(input?.roundCount, 0))}回合`,
      outcome,
    ].filter(Boolean).join(' · ');
  }

  /*
   * 多目标交锋的步骤分组。
   *
   * 一次 AoE 会对每个目标各产生一串效果事实，平铺成一条步骤流后
   * "谁挨了什么"就糊在一起了（实测一次【迟缓光环】命中 3 人 → 6 条属性/判定修正混排）。
   * 目标多于一个时按承受者分组，每组内部仍保持真实时序。
   * 不指向具体目标的步骤（声明、支付、窗口）留在共享段，不重复到每一组。
   */
  function groupStepsByTarget(steps = [], actorName = '') {
    const rows = Array.isArray(steps) ? steps : [];
    const targets = unique(
      rows.map(step => text(step?.targetName)).filter(name => name && name !== text(actorName)),
    );
    if (targets.length <= 1) return null;
    const shared = rows.filter(step => {
      const targetName = text(step?.targetName);
      return !targetName || targetName === text(actorName);
    });
    return {
      shared,
      groups: targets.map(targetName => ({
        targetName,
        steps: rows.filter(step => text(step?.targetName) === targetName),
      })).filter(group => group.steps.length),
    };
  }

  /*
   * 链路收敛统计（B 层）
   *
   * 用途不是给玩家看，是回答"当前决策链里哪些阶段真的在改变结果、哪些只是在烧 CPU"。
   * 例如：非支配筛选后前沿恒为 1，说明多维支配机制没有实际参与选择；
   *       SEEDED_SOFTMAX 触发率为 0，说明随机温度那套可以整体去掉；
   *       某个排除码从不触发，它的判定开销是白花的；
   *       硬排除后候选归零的比例高，说明候选生成在大量产出必然被排除的候选。
   * 这些数字全部来自既有投影，不进决策热路径，也不需要引擎改动。
   */
  function buildPipelineStats(chain = []) {
    /* 统计以"决策"为单位而不是"链节点"，因为一次交锋里可能挂着主动方与应对方两个决策，
       只数节点会漏掉反应侧的判断。 */
    const nodes = (Array.isArray(chain) ? chain : [])
      .flatMap(node => (Array.isArray(node?.decisions) ? node.decisions : []))
      .filter(entry => entry?.trace)
      .map(entry => ({ decision: entry.trace, kind: entry.kind }));
    const tally = (values) => {
      const counts = new Map();
      values.forEach(value => {
        const key = text(value) || '(未标注)';
        counts.set(key, (counts.get(key) || 0) + 1);
      });
      return [...counts.entries()]
        .map(([key, count]) => ({ key, count }))
        .sort((left, right) => right.count - left.count || left.key.localeCompare(right.key));
    };

    const candidateCounts = nodes.map(node => number(node.decision.candidateCount, 0));
    const stageRows = new Map();
    nodes.forEach(node => {
      (node.decision.narrowing || []).forEach(step => {
        const stage = text(step?.stage);
        if (!stage) return;
        if (!stageRows.has(stage)) {
          stageRows.set(stage, { stage, occurrences: 0, totalBefore: 0, totalAfter: 0, emptied: 0 });
        }
        const row = stageRows.get(stage);
        row.occurrences += 1;
        row.totalBefore += number(step?.before, 0);
        row.totalAfter += number(step?.after, 0);
        if (number(step?.before, 0) > 0 && number(step?.after, 0) === 0) row.emptied += 1;
      });
    });

    const reconciliationTotals = (Array.isArray(chain) ? chain : []).reduce((totals, node) => {
      const summary = node?.reconciliationSummary || {};
      Object.keys(totals).forEach(key => {
        totals[key] += Math.max(0, number(summary?.[key], 0));
      });
      return totals;
    }, {
      total: 0,
      confirmed: 0,
      missed: 0,
      preempted: 0,
      unconfirmed: 0,
      magnitudeUnexplained: 0,
      predictionExceedsTargetHp: 0,
      rawDamageModelDiverged: 0,
    });

    return {
      decisionCount: nodes.length,
      candidateCount: {
        min: candidateCounts.length ? Math.min(...candidateCounts) : 0,
        max: candidateCounts.length ? Math.max(...candidateCounts) : 0,
        mean: candidateCounts.length
          ? Number((candidateCounts.reduce((sum, value) => sum + value, 0) / candidateCounts.length).toFixed(2))
          : 0,
      },
      selectionLabels: tally(nodes.map(node => node.decision.selectionLabel)),
      /* wasOptimal=false 的占比就是"随机取舍实际改变了多少次决策"。
         为 0 说明温度机制从未真正生效。 */
      optimality: {
        optimal: nodes.filter(node => node.decision.wasOptimal === true).length,
        suboptimal: nodes.filter(node => node.decision.wasOptimal === false).length,
        notApplicable: nodes.filter(node => node.decision.wasOptimal === null).length,
      },
      rejectionCodes: tally(nodes.flatMap(node =>
        (node.decision.candidates || [])
          .filter(candidate => candidate.status === 'EXCLUDED')
          .map(candidate => candidate.reasonCode)
      )),
      /* emptied：该阶段把候选清空的次数。硬排除阶段频繁清空 = 候选生成在做无用功。 */
      narrowingStages: [...stageRows.values()].map(row => ({
        ...row,
        meanBefore: row.occurrences ? Number((row.totalBefore / row.occurrences).toFixed(2)) : 0,
        meanAfter: row.occurrences ? Number((row.totalAfter / row.occurrences).toFixed(2)) : 0,
      })),
      decisionKinds: tally(nodes.map(node => node.kind)),
      reconciliation: reconciliationTotals,
    };
  }

  /* 单位资源读有效值（11-18 生命超上限显示修正）：和 BattleRuntime getBattleSnapshot 同一读法——上限含面板修正（真身的生命上限修正等），
     当前值按有效上限截断。原先直接读原始字段：生命上限加成结束后原始 hp 不扣（BattlePreview syncLifeMaxGain 只截断），
     战报就写出「HP 43284/11521」；加成还在时又把有效上限写成基础上限。拿不到 BattlePreview 时退回原始字段。 */
  function effectiveUnitResources(unit = {}) {
    const preview = root.__LWCS_BATTLE_PREVIEW__;
    const raw = {
      hp: number(unit?.hp ?? unit?.HP ?? unit?.属性?.HP, 0),
      hpMax: Math.max(1, number(unit?.hp_max ?? unit?.HP上限 ?? unit?.属性?.HP上限, 1)),
      soul: number(unit?.sp ?? unit?.魂力 ?? unit?.属性?.魂力, 0),
      soulMax: Math.max(0, number(unit?.sp_max ?? unit?.魂力上限 ?? unit?.属性?.魂力上限, 0)),
      spirit: number(unit?.men ?? unit?.精神力 ?? unit?.属性?.精神力, 0),
      spiritMax: Math.max(0, number(unit?.men_max ?? unit?.精神力上限 ?? unit?.属性?.精神力上限, 0)),
      stamina: number(unit?.vit ?? unit?.sta ?? unit?.体力 ?? unit?.属性?.体力, 0),
      staminaMax: Math.max(0, number(unit?.vit_max ?? unit?.sta_max ?? unit?.体力上限 ?? unit?.属性?.体力上限, 0)),
    };
    if (!preview || typeof preview.readHp !== 'function' || typeof preview.readResourceMax !== 'function' || !unit || typeof unit !== 'object') return raw;
    try {
      return {
        hp: number(preview.readHp(unit), raw.hp), hpMax: Math.max(1, number(preview.readHpMax(unit), raw.hpMax)),
        soul: number(preview.readResource(unit, '魂力'), raw.soul), soulMax: Math.max(0, number(preview.readResourceMax(unit, '魂力'), raw.soulMax)),
        spirit: number(preview.readResource(unit, '精神力'), raw.spirit), spiritMax: Math.max(0, number(preview.readResourceMax(unit, '精神力'), raw.spiritMax)),
        stamina: number(preview.readResource(unit, '体力'), raw.stamina), staminaMax: Math.max(0, number(preview.readResourceMax(unit, '体力'), raw.staminaMax)),
      };
    } catch (error) {
      return raw;
    }
  }

  function unitStateFromSnapshot(unit = {}, side = '', directory = new Map(), visibilityMode = 'DEVELOPER') {
    const id = publicEntityId(directory, unit?.id || unit?.召唤键 || unit?.name || unit?.名称);
    const name = publicEntityName(directory, unit?.id || unit?.召唤键 || unit?.name || unit?.名称, unit?.name || unit?.名称);
    const hidePrivateResources = visibilityMode !== 'DEVELOPER' && side === 'enemy';
    const effective = effectiveUnitResources(unit);
    const hp = effective.hp;
    const stamina = effective.stamina;
    const rawActionState = text(
      unit?.__战斗失能原因 || unit?.actionState || unit?.行动状态,
    );
    const explicitIncapacity = /(?:DEAD|UNCONSCIOUS|INCAPACITATED|STAMINA_EXHAUSTED|SUBDUED|SURRENDERED|WITHDRAWN|CONTROLLED|UNAVAILABLE|ABYSS_REPELLED|退回深渊|死亡|昏迷|失去战斗力|体力耗尽|被制服|认输|撤离|受控制|暂时无法行动)/iu.test(rawActionState);
    const actionState = hp <= 0 && !explicitIncapacity
      ? 'INCAPACITATED'
      : stamina <= 0 && !explicitIncapacity
        ? 'STAMINA_EXHAUSTED'
        : (rawActionState || 'ACTIVE');
    const states = Array.isArray(unit?.状态效果)
      ? unit.状态效果.map(state => text(state?.name || state?.状态 || state?.状态名称)).filter(Boolean)
      : Object.entries(unit?.状态效果 || {}).map(([stateKey, state]) =>
          text(state?.name || state?.状态 || state?.状态名称 || stateKey)
        ).filter(Boolean);
    return {
      id,
      name,
      side,
      hp,
      hpMax: effective.hpMax,
      shield: Math.max(0, number(unit?.shield ?? unit?.护盾, 0)),
      resourceVisibility: hidePrivateResources ? 'HIDDEN' : 'PUBLIC',
      resources: hidePrivateResources ? null : {
        soul: effective.soul,
        soulMax: effective.soulMax,
        spirit: effective.spirit,
        spiritMax: effective.spiritMax,
        stamina,
        staminaMax: effective.staminaMax,
      },
      actionState: playerActionStateName(
        actionState,
        directory,
      ),
      states: unique(states.map(state => playerStateName(state, directory))),
      summon: !!text(unit?.召唤键 || unit?.单位性质),
      hostName: playerSafeText(unit?.宿主名, directory),
      remainingWindows: Math.max(0, number(unit?.剩余窗口, 0)),
    };
  }

  function initialUnitStates(draft = {}, directory = new Map()) {
    const snapshot = draft?.initialSnapshot || draft?.finalSnapshot || {};
    const states = new Map();
    snapshotUnits(snapshot).forEach(({ unit, side }) => {
      const state = unitStateFromSnapshot(unit, side, directory);
      states.set(state.id, state);
      if (state.name && !states.has(state.name)) states.set(state.name, state);
    });
    return states;
  }

  function findUnitState(states = new Map(), directory = new Map(), rawId = '', rawName = '') {
    const publicId = publicEntityId(directory, rawId || rawName);
    const publicName = publicEntityName(directory, rawId || rawName, rawName || rawId);
    return states.get(publicId) || states.get(publicName) || null;
  }

  function rejectedStateApplication(event = {}) {
    const kind = text(event?.eventKind);
    if (!['state_apply', 'state_replace'].includes(kind)) return false;
    const outcome = text(event?.resultState || event?.result || event?.actionStatus).toUpperCase();
    return outcome !== 'SUCCESS' && outcome !== 'APPLIED';
  }

  function applyFactToRoundState(states = new Map(), fact = {}, rawEvent = {}, directory = new Map()) {
    const meta = rawEvent?.meta && typeof rawEvent.meta === 'object' ? rawEvent.meta : {};
    const movement = rawEvent?.ruleCode === 'PERSISTENT_STATE_TRANSFER' || meta.source === 'persistent_state_transfer'
      ? runtime.describeStateMovement(rawEvent) : null;
    if (movement) {
      if (movement.known && movement.count > 0) for (const observation of movement.units) {
        const unit = findUnitState(states, directory, observation.unitId, observation.unitName);
        if (unit) unit.states = unique(observation.stateNames.map(name => playerStateName(name, directory)).filter(Boolean));
      }
      return;
    }
    if (rawEvent?.ruleCode === 'MECHANISM_GRANT_EXPIRED' && !runtime.describeGrantedStateExpiry(rawEvent).known) return;
    const target = findUnitState(states, directory, rawEvent?.targetId, rawEvent?.targetName);
    const actor = findUnitState(states, directory, rawEvent?.actorId, rawEvent?.actorName);
    const kind = fact.eventKind;
    const sustainUnits = sustainBreakUnitStates(rawEvent);
    if (sustainUnits) for (const observation of sustainUnits) {
      const holder = findUnitState(states, directory, observation.targetId);
      if (holder) holder.states = unique(observation.stateNames.map(name => playerStateName(name, directory)).filter(Boolean));
    }
    if (rawEvent?.ruleCode === 'STATE_WINDOW_EXPIRED' && Object.hasOwn(meta, 'remainingStateNames')) {
      const expiry = runtime.describeObservedStateExpiry(rawEvent);
      if (target && expiry.remainingStateNames !== null) target.states = unique(expiry.remainingStateNames.map(name => playerStateName(name, directory)).filter(Boolean));
      return;
    }
    const persistentRemovedNames = persistentRemovalStateNames(rawEvent, directory);
    const damage = number(rawEvent?.appliedDamage ?? meta?.appliedDamage ?? rawEvent?.damage ?? meta?.damage, 0);
    const stateTickDelta = number(rawEvent?.delta ?? meta?.delta, 0);
    if (target && kind === 'state_tick' && isHealingStateTick(rawEvent) && stateTickDelta > 0) {
      target.hp = Math.min(target.hpMax, target.hp + stateTickDelta);
    } else if (target && damage > 0 && ['hit_result', 'state_tick', 'reflect_damage', 'self_damage'].includes(kind)) {
      target.hp = Math.max(0, target.hp - damage);
    }
    const delta = number(rawEvent?.delta ?? meta?.delta, 0);
    if ((kind === 'resource_change' || kind === 'round_recover') && delta !== 0) {
      const resource = text(rawEvent?.resource || meta?.resourceKey || meta?.resource);
      const unit = target || actor;
      if (unit) {
        if (/生命|hp/i.test(resource)) unit.hp = Math.max(0, Math.min(unit.hpMax, unit.hp + delta));
        else if (/护盾|shield/i.test(resource)) unit.shield = Math.max(0, unit.shield + delta);
        else if (/魂力|sp|soul/i.test(resource)) unit.resources.soul += delta;
        else if (/精神|men|spirit/i.test(resource)) unit.resources.spirit += delta;
        else if (/体力|vit|sta|stamina/i.test(resource)) unit.resources.stamina += delta;
      }
    }
    if (kind === 'shield_create' && target) target.shield += Math.max(0, number(meta?.amount ?? rawEvent?.amount, 0));
    if (['state_apply', 'state_replace'].includes(kind) && !rejectedStateApplication(rawEvent) && target && fact.stateName) {
      target.states = unique([...target.states, fact.stateName]);
    }
    if (target && readSustainBreakReason(rawEvent) && Array.isArray(meta.remainingStateNames)) {
      target.states = unique(meta.remainingStateNames.map(name => playerStateName(name, directory)).filter(Boolean));
    } else if (target && persistentRemovedNames !== null) {
      if (Array.isArray(meta.remainingStateNames)) {
        target.states = unique(meta.remainingStateNames.map(name => playerStateName(name, directory)).filter(Boolean));
      }
    } else if (['state_remove', 'state_expire'].includes(kind) && target && fact.stateName) {
      target.states = target.states.filter(name => name !== fact.stateName);
    }
  }

  function cloneSideUnits(states = new Map()) {
    const uniqueStates = [...new Set([...states.values()])];
    return {
      player: uniqueStates.filter(unit => unit.side === 'player').map(cloneValue),
      enemy: uniqueStates.filter(unit => unit.side === 'enemy').map(cloneValue),
    };
  }

  function projectUnitStateForVisibility(unit = {}, visibilityMode = 'PLAYER') {
    const projected = cloneValue(unit);
    if (visibilityMode !== 'DEVELOPER' && text(projected?.side).toLowerCase() === 'enemy') {
      projected.resourceVisibility = 'HIDDEN';
      projected.resources = null;
    }
    return projected;
  }

  function projectRoundOverviewForVisibility(rows = [], visibilityMode = 'PLAYER') {
    if (visibilityMode === 'DEVELOPER') return rows;
    return (Array.isArray(rows) ? rows : []).map(row => ({
      ...row,
      units: {
        player: (Array.isArray(row?.units?.player) ? row.units.player : [])
          .map(unit => projectUnitStateForVisibility(unit, visibilityMode)),
        enemy: (Array.isArray(row?.units?.enemy) ? row.units.enemy : [])
          .map(unit => projectUnitStateForVisibility(unit, visibilityMode)),
      },
    }));
  }

  function opportunityFactKey(event = {}, fact = {}) {
    const meta = event?.meta && typeof event.meta === 'object' ? event.meta : {};
    const opportunityId = text(
      event?.opportunityId ||
      event?.grantId ||
      meta?.opportunityId ||
      meta?.grantId,
    );
    if (!opportunityId) return '';
    return `${text(fact?.actorId || event?.actorId || event?.actorName)}|${opportunityId}`;
  }

  function executedRoundNumbers(draft = {}, ledger = []) {
    const explicit = Array.isArray(draft?.executedRoundNumbers)
      ? draft.executedRoundNumbers.map(value => Math.max(0, number(value, 0))).filter(value => value > 0)
      : [];
    const fromLedger = ledger
      .map(event => Math.max(0, number(event?.round ?? event?.absoluteRound, 0)))
      .filter(value => value > 0);
    const rounds = [...new Set(explicit.length ? explicit : fromLedger)].sort((left, right) => left - right);
    if (rounds.length) return rounds;
    const count = Math.max(0, number(draft?.actualRoundCount, 0));
    const start = Math.max(1, number(draft?.roundStart, 1));
    return Array.from({ length: count }, (_, index) => start + index);
  }

  function buildRoundOverview(
    draft = {},
    ledger = [],
    factsById = new Map(),
    exchanges = [],
    directory = new Map(),
    visibilityMode = 'DEVELOPER',
  ) {
    const states = initialUnitStates(draft, directory);
    const exchangeByRound = new Map();
    exchanges.forEach(exchange => {
      if (!exchangeByRound.has(exchange.round)) exchangeByRound.set(exchange.round, []);
      exchangeByRound.get(exchange.round).push(exchange.exchangeId);
    });
    const rawEventsByRound = new Map();
    ledger.forEach(event => {
      const round = Math.max(0, number(event?.round, 0));
      if (!rawEventsByRound.has(round)) rawEventsByRound.set(round, []);
      rawEventsByRound.get(round).push(event);
    });
    const rows = [];
    for (const round of executedRoundNumbers(draft, ledger)) {
      const events = rawEventsByRound.get(round) || [];
      const factIds = events.map(event => text(event?.eventId)).filter(Boolean);
      events.forEach(event => {
        const fact = factsById.get(text(event?.eventId));
        if (fact) applyFactToRoundState(states, fact, event, directory);
      });
      const roundFacts = factIds.map(factId => factsById.get(factId)).filter(Boolean);
      const damageBySide = { player: 0, enemy: 0 };
      roundFacts.forEach(fact => {
        const token = fact.numericTokens.find(item => item.label === '最终伤害');
        if (token && ['player', 'enemy'].includes(fact.actorSide)) damageBySide[fact.actorSide] += Math.max(0, number(token.value, 0));
      });
      const rawResourceEvents = roundFacts
        .filter(fact => fact.numericTokens.some(token => token.sourceType === 'RESOURCE'))
        .map(fact => {
          const targetSide = ['player', 'enemy'].includes(text(fact.targetSide))
            ? text(fact.targetSide)
            : text(fact.actorSide);
          const actorSide = ['player', 'enemy'].includes(text(fact.actorSide))
            ? text(fact.actorSide)
            : targetSide;
          return {
            factId: fact.factId,
            actorId: fact.actorId,
            actorName: fact.actorName,
            targetName: fact.targetName,
            actorSide,
            targetSide,
            token: fact.numericTokens.find(token => token.sourceType === 'RESOURCE'),
          };
        });
      const visibleResourceEvents = visibilityMode !== 'DEVELOPER'
        ? rawResourceEvents.filter(event => event.targetSide === 'player')
        : rawResourceEvents;
      const resourceEvents = visibilityMode !== 'DEVELOPER'
        ? visibleResourceEvents.map(({ actorSide, targetSide, ...event }) => event)
        : visibleResourceEvents;
      const rawEventsById = new Map(events.map(event => [text(event?.eventId), event]));
      const shieldBySide = {
        player: { gained: 0, absorbed: 0, lost: 0 },
        enemy: { gained: 0, absorbed: 0, lost: 0 },
      };
      roundFacts.forEach(fact => {
        const side = ['player', 'enemy'].includes(fact.targetSide)
          ? fact.targetSide
          : fact.actorSide;
        if (!shieldBySide[side]) return;
        fact.numericTokens.forEach(token => {
          const amount = Math.max(0, Math.abs(number(token.value, 0)));
          if (token.label === '护盾增加') shieldBySide[side].gained += amount;
          if (token.label === '护盾吸收') shieldBySide[side].absorbed += amount;
          if (token.label === '护盾损耗') shieldBySide[side].lost += amount;
        });
      });
      const resourceDeltaBySide = { player: {}, enemy: {} };
      visibleResourceEvents.forEach(event => {
        const side = event.targetSide === 'player' || event.targetSide === 'enemy'
          ? event.targetSide
          : event.actorSide;
        if (!side || !resourceDeltaBySide[side]) return;
        const resource = text(event.token?.unit || event.token?.resource || '未标明资源').trim() || '未标明资源';
        resourceDeltaBySide[side][resource] =
          number(resourceDeltaBySide[side][resource], 0) + number(event.token?.value, 0);
      });
      const assetEvents = roundFacts.filter(fact => ['create', 'item_consume'].includes(fact.eventKind));
      const createdItemCount = assetEvents
        .filter(fact => fact.eventKind === 'create')
        .reduce((sum, fact) => sum + Math.max(1, number(rawEventsById.get(fact.factId)?.count, 1)), 0);
      const consumedItemCount = assetEvents
        .filter(fact => fact.eventKind === 'item_consume')
        .reduce((sum, fact) => sum + Math.max(1, number(rawEventsById.get(fact.factId)?.count, 1)), 0);
      const stateEvents = roundFacts.filter(fact => /state_/.test(fact.eventKind)).map(fact => fact.factId);
      const stateChangeCount = stateEvents.filter(factId => {
        const rawEvent = rawEventsById.get(factId);
        return !rejectedStateApplication(rawEvent) && !isMissingSustainEffectDiagnostic(rawEvent);
      }).length;
      const summonEvents = roundFacts.filter(fact => /summon_/.test(fact.eventKind)).map(fact => fact.factId);
      const attributeEvents = roundFacts.filter(fact =>
        fact.eventKind === 'effect_resolved' &&
        fact.numericTokens.some(token => token.sourceType === 'ATTRIBUTE')
      );
      const opportunityFacts = roundFacts.filter(fact => {
        if (!['lost_opportunity', 'action_cancelled', 'blocked_action'].includes(fact.eventKind)) return false;
        const rawEvent = rawEventsById.get(fact.factId);
        return text(rawEvent?.ruleCode || rawEvent?.meta?.reasonCode) !== 'BATTLE_TERMINAL';
      });
      const opportunityFactByKey = new Map();
      opportunityFacts.forEach(fact => {
        const key = opportunityFactKey(rawEventsById.get(fact.factId), fact) || `fact:${fact.factId}`;
        const current = opportunityFactByKey.get(key);
        if (!current || (fact.eventKind === 'lost_opportunity' && current.eventKind !== 'lost_opportunity')) {
          opportunityFactByKey.set(key, fact);
        }
      });
      const canonicalOpportunityFacts = [...opportunityFactByKey.values()];
      const lostOpportunityFactIds = canonicalOpportunityFacts.map(fact => fact.factId);
      const lostOpportunityCount = canonicalOpportunityFacts.length;
      const summaryFactIds = roundFacts.filter(fact => fact.eventKind === 'round_summary').map(fact => fact.factId);
      const passiveFacts = roundFacts.filter(fact =>
        fact.canonicalFactOwner === `round:${round}` && fact.eventKind !== 'round_summary'
      );
      const lostOpportunityKeys = new Set(passiveFacts
        .filter(fact => fact.eventKind === 'lost_opportunity')
        .map(fact => opportunityFactKey(rawEventsById.get(fact.factId), fact))
        .filter(Boolean));
      const passiveSummaryFacts = passiveFacts.filter(fact => {
        const rawEvent = rawEventsById.get(fact.factId);
        if (text(rawEvent?.ruleCode || rawEvent?.meta?.reasonCode) === 'BATTLE_TERMINAL') return false;
        const targetSide = ['player', 'enemy'].includes(text(fact?.targetSide))
          ? text(fact.targetSide)
          : text(fact?.actorSide);
        if (
          visibilityMode !== 'DEVELOPER' &&
          targetSide === 'enemy' &&
          fact.numericTokens.some(token => token.sourceType === 'RESOURCE')
        ) return false;
        if (!['action_cancelled', 'blocked_action'].includes(fact.eventKind)) return true;
        const key = opportunityFactKey(rawEventsById.get(fact.factId), fact);
        return !key || !lostOpportunityKeys.has(key);
      });
      const summaryParts = [];
      if (damageBySide.player > 0 || damageBySide.enemy > 0) {
        summaryParts.push(`我方造成${damageBySide.player}点伤害，敌方造成${damageBySide.enemy}点伤害`);
      }
      const shieldParts = [
        ['我方', shieldBySide.player],
        ['敌方', shieldBySide.enemy],
      ].flatMap(([label, values]) => [
        // 护盾值按比例算会带小数（擂台连场模拟里出现「护盾增加2283.9999999999995点」），合计后取整显示。
        values.gained > 0 ? `${label}护盾增加${Math.round(values.gained)}点` : '',
        values.absorbed > 0 ? `${label}护盾吸收${Math.round(values.absorbed)}点伤害` : '',
        Math.round(values.lost - values.absorbed) > 0 ? `${label}另有${Math.round(values.lost - values.absorbed)}点护盾消散` : '',
      ]).filter(Boolean);
      if (shieldParts.length) summaryParts.push(shieldParts.join('，'));
      const resourceParts = Object.entries(resourceDeltaBySide).flatMap(([side, resources]) => {
        const sideLabel = side === 'player' ? '我方' : '敌方';
        return Object.entries(resources)
          .filter(([, delta]) => number(delta, 0) !== 0)
          .map(([resource, delta]) =>
            `${sideLabel}${resource}净变化${number(delta, 0) > 0 ? '+' : ''}${displayNumber(number(delta, 0))}点`,
          );
      });
      if (resourceEvents.length) {
        summaryParts.push(resourceParts.length ? resourceParts.join('，') : `发生${resourceEvents.length}项资源变化`);
      }
      if (createdItemCount || consumedItemCount) {
        summaryParts.push([
          createdItemCount ? `制作${createdItemCount}件物品` : '',
          consumedItemCount ? `消耗${consumedItemCount}件物品` : '',
        ].filter(Boolean).join('，'));
      }
      if (stateChangeCount) summaryParts.push(`发生${stateChangeCount}项状态变化`);
      if (summonEvents.length) summaryParts.push(`发生${summonEvents.length}项召唤变化`);
      if (attributeEvents.length) {
        summaryParts.push(unique(attributeEvents.map(fact => fact.summary)).join('；'));
      }
      if (lostOpportunityCount) summaryParts.push(`${lostOpportunityCount}次行动机会未能执行`);
      if (!summaryParts.length) summaryParts.push('本回合未产生生命、护盾、资源或物品变化，行动与窗口事实已完整记录');
      let passiveSummary;
      if (visibilityMode === 'DEVELOPER') {
        passiveSummary = unique(passiveSummaryFacts.map(fact => fact.summary)).join('；');
      } else {
        const naturalRecoveryByResource = new Map();
        const otherPassiveSummaries = [];
        passiveSummaryFacts.forEach(fact => {
          const rawEvent = rawEventsById.get(fact.factId);
          const operation = text(rawEvent?.operation || rawEvent?.meta?.operation).toUpperCase();
          if (fact.eventKind !== 'round_recover' && operation !== 'NATURAL_RECOVERY') {
            otherPassiveSummaries.push(fact.summary);
            return;
          }
          const resource = resourceName(rawEvent);
          const amount = Math.abs(number(rawEvent?.meta?.amount ?? rawEvent?.amount ?? rawEvent?.meta?.delta ?? rawEvent?.delta, 0));
          naturalRecoveryByResource.set(resource, number(naturalRecoveryByResource.get(resource), 0) + amount);
        });
        const recoverySummary = [...naturalRecoveryByResource.entries()]
          .filter(([, amount]) => amount > 0)
          .map(([resource, amount]) => `${resource}${displayNumber(amount)}点`)
          .join('、');
        passiveSummary = [recoverySummary ? `我方自然恢复：${recoverySummary}` : '', ...unique(otherPassiveSummaries)]
          .filter(Boolean)
          .join('；');
      }
      rows.push({
        round,
        headline: damageBySide.player > 0 || damageBySide.enemy > 0
          ? [
              damageBySide.player > 0 ? `我方造成${damageBySide.player}点伤害` : '',
              damageBySide.enemy > 0 ? `敌方造成${damageBySide.enemy}点伤害` : '',
            ].filter(Boolean).join('，')
          : stateChangeCount
            ? `本回合发生${stateChangeCount}项状态变化`
            : lostOpportunityCount
              ? `本回合有${lostOpportunityCount}次行动机会未能执行`
              : '本回合结算完成',
        factIds,
        canonicalFactIds: summaryFactIds,
        passiveFactIds: passiveFacts.map(fact => fact.factId),
        passiveSummary,
        exchangeIds: exchangeByRound.get(round) || [],
        summary: summaryParts.join('；'),
        damageBySide,
        shieldBySide,
        resourceEvents,
        resourceDeltaBySide,
        assetEventFactIds: assetEvents.map(fact => fact.factId),
        stateEventFactIds: stateEvents,
        summonEventFactIds: summonEvents,
        attributeEventFactIds: attributeEvents.map(fact => fact.factId),
        lostOpportunityFactIds,
        lostOpportunityCount,
        units: cloneSideUnits(states),
      });
    }
    return rows;
  }

  function finalSide(snapshot = {}, side = 'player', directory = new Map(), visibilityMode = 'DEVELOPER') {
    return snapshotTeam(snapshot, side).map(unit => unitStateFromSnapshot(unit, side, directory, visibilityMode));
  }

  function projectPlayerValue(value, directory = new Map(), key = '') {
    if (typeof value === 'string') return playerSafeText(value, directory);
    if (Array.isArray(value)) return value.map(item => projectPlayerValue(item, directory, key));
    if (!value || typeof value !== 'object') return value;
    const result = {};
    Object.entries(value).forEach(([childKey, childValue]) => {
      if (childKey.endsWith('Id') && typeof childValue === 'string' && childValue) {
        const entityReferenceKeys = new Set(['unitId', 'actorId', 'targetId', 'sourceActorId', 'hostId']);
        if (entityReferenceKeys.has(childKey)) {
          result[childKey] = publicEntityId(directory, childValue);
        } else if (childKey === 'sourceEventId' || childKey === 'eventId') {
          result[childKey] = text(childValue);
        } else {
          result[childKey] = '';
        }
        return;
      }
      result[childKey] = projectPlayerValue(childValue, directory, childKey);
    });
    return result;
  }

  function projectTerminalResult(terminal = {}, visibilityMode = 'PLAYER', directory = new Map()) {
    if (visibilityMode === 'DEVELOPER') return cloneValue(terminal || {});
    return projectPlayerValue(terminal || {}, directory, 'terminalResult');
  }

  function sideMetric(units = [], includeResources = true) {
    const alive = units.filter(unit => unit.hp > 0 && !/死亡/.test(unit.actionState)).length;
    const combatReady = units.filter(unit =>
      unit.hp > 0 && !/死亡|失去战斗力|昏迷|退回深渊/.test(unit.actionState)
    ).length;
    const hpRatio = units.length
      ? units.reduce((sum, unit) => sum + unit.hp / Math.max(1, unit.hpMax), 0) / units.length
      : 0;
    const resourceRatio = includeResources && units.length
      ? units.reduce((sum, unit) => {
          const soul = unit.resources.soulMax > 0 ? unit.resources.soul / unit.resources.soulMax : 1;
          const spirit = unit.resources.spiritMax > 0 ? unit.resources.spirit / unit.resources.spiritMax : 1;
          const stamina = unit.resources.staminaMax > 0 ? unit.resources.stamina / unit.resources.staminaMax : 1;
          return sum + (soul + spirit + stamina) / 3;
        }, 0) / units.length
      : null;
    return {
      alive,
      combatReady,
      total: units.length,
      hpRatio,
      resourceRatio,
      score: combatReady * 100 + hpRatio * 60 + (resourceRatio === null ? 0 : resourceRatio * 20),
    };
  }

  function terminalText(terminal = {}) {
    const winner = text(terminal?.winner);
    if (winner === 'player') return '我方获胜';
    if (winner === 'enemy') return '敌方获胜';
    if (winner === 'draw') return '双方未分胜负';
    return terminal?.terminal === true ? '战斗已结束' : '战斗仍在继续';
  }

  /* 终局的种类（T26 第 1 批）：平局不再一律写成「达到回合上限」。terminal 是 terminalResult 或 battle_objective_resolved 的 meta。
     TRUCE 罢手成立 / CONFLICT 双方条件同时成立 / MUTUAL_EXHAUSTION 双方同时失去战斗能力 / TIME_LIMIT 上限平局 /
     TIME_LIMIT_HOLDOUT 上限判守方胜（接满攻击次数，攻方没出满）/ CONDITION 某条胜负条件成立 / '' 未结束。 */
  function terminalOutcomeCode(terminal = {}) {
    const status = text(terminal?.status).toUpperCase();
    const winner = text(terminal?.winner);
    const reason = text(terminal?.terminalReason).toUpperCase();
    const details = Array.isArray(terminal?.matchedDetails) ? terminal.matchedDetails : [];
    if (status === 'TRUCE' || details.some(item => text(item?.condition?.type).toUpperCase() === 'TRUCE')) return 'TRUCE';
    const matchedCondition = details.some(item => item?.matched === true && item?.condition);
    if (winner === 'draw') {
      if (reason === 'OBJECTIVE_CONFLICT') return 'CONFLICT';
      if (reason === 'BATTLEFIELD_EXHAUSTION') return 'MUTUAL_EXHAUSTION';
      if (terminal?.timeLimitReached === true || reason === 'ROUND_LIMIT_REACHED') return 'TIME_LIMIT';
      return matchedCondition ? 'CONFLICT' : 'TIME_LIMIT';
    }
    if ((winner === 'player' || winner === 'enemy') && terminal?.timeLimitReached === true && !matchedCondition && reason === 'ROUND_LIMIT_SHARE') return 'TIME_LIMIT_SHARE';
    if ((winner === 'player' || winner === 'enemy') && terminal?.timeLimitReached === true && !matchedCondition) return 'TIME_LIMIT_HOLDOUT';
    if (winner === 'player' || winner === 'enemy') return 'CONDITION';
    return '';
  }

  // 到上限判攻方输（T20，第 7 条拍板）：守方撑满回合，攻方没能在约定回合内出满 X 次，归入守方达成赌约。
  function timeLimitHoldoutText(terminal = {}) {
    const groups = terminal?.objectives || {};
    const group = text(terminal?.winner) === 'player' ? groups.victory : groups.defeat;
    const condition = (Array.isArray(group?.conditions) ? group.conditions : [])
      .find(item => text(item?.type).toUpperCase() === 'ATTACKS_ENDURED');
    const count = Math.max(0, Math.floor(number(condition?.count, 0)));
    return `守方撑满回合上限，攻方没能在约定回合内出满${count > 0 ? `${count}次` : '约定次数的'}攻击，守方达成赌约`;
  }

  function terminalOutcomeText(terminal = {}) {
    const code = terminalOutcomeCode(terminal);
    if (code === 'TRUCE') return '双方罢手，本场平局';
    if (code === 'CONFLICT') return '双方终止条件同时成立，本场平局';
    if (code === 'MUTUAL_EXHAUSTION') return '双方同时失去战斗能力，本场平局';
    if (code === 'TIME_LIMIT') return '达到回合上限，双方未分胜负';
    if (code === 'TIME_LIMIT_HOLDOUT') return timeLimitHoldoutText(terminal);
    if (code === 'TIME_LIMIT_SHARE') return timeLimitShareText(terminal);
    return '';
  }

  // 到上限按剩余血量份额判（Q-02，用户 12-05）：没有撑满方时，双方核心单位（排除召唤物）剩余生命占比多的一方胜。
  function timeLimitShareText(terminal = {}) {
    const share = terminal?.timeLimitShare || {}, pct = v => `${Math.round(Math.max(0, number(v, 0)) * 100)}%`;
    return `达到回合上限，按双方剩余血量份额判定（我方 ${pct(share.player)}、敌方 ${pct(share.enemy)}），${text(terminal?.winner) === 'player' ? '我方' : '敌方'}胜`;
  }

  function terminalConditionText(terminal = {}) {
    const detail = (Array.isArray(terminal?.matchedDetails) ? terminal.matchedDetails : [])
      .find(item => item?.matched === true && item?.condition);
    const condition = detail?.condition || null;
    if (!condition) {
      const code = terminalOutcomeCode(terminal);
      if (code === 'TRUCE') return '双方罢手';
      if (code === 'TIME_LIMIT_HOLDOUT') return timeLimitHoldoutText(terminal);
      if (code === 'TIME_LIMIT_SHARE') return '达到回合上限，按剩余血量份额判';
      return terminal?.timeLimitReached === true ? '达到回合上限' : '';
    }
    const sideLabel = text(condition?.side).toUpperCase() === 'PLAYER' ? '我方' : '敌方';
    const unitNames = unique(
      (Array.isArray(detail?.unitResults) ? detail.unitResults : [])
        .filter(item => item?.matched === true)
        .map(item => text(item?.unitName || item?.unitId))
        .filter(Boolean),
    );
    const targetLabel = unitNames.length
      ? compactEntityNames(unitNames)
      : text(condition?.scope).toUpperCase() === 'ALL'
        ? `${sideLabel}全体`
        : sideLabel;
    const type = text(condition?.type).toUpperCase();
    if (type === 'HP_RATIO_AT_OR_BELOW') {
      return `${targetLabel}生命降至${displayNumber(number(condition?.threshold, 0) * 100)}%或以下`;
    }
    if (type === 'ROUND_REACHED') {
      return `${sideLabel}坚持至第${Math.max(1, number(condition?.round, 1))}回合`;
    }
    if (type === 'TEAM_INCAPACITATED') return `${sideLabel}全员失去战斗能力`;
    if (type === 'UNIT_INCAPACITATED') return `${targetLabel}失去战斗能力`;
    if (type === 'TEAM_DEAD') return `${sideLabel}全员死亡`;
    if (type === 'UNIT_DEAD') return `${targetLabel}死亡`;
    if (type === 'UNIT_DAMAGED') return `${targetLabel}受到伤害`;
    if (type === 'WITHDRAW_SUCCESS') return `${sideLabel}成功撤离`;
    // 交手约定与资源条件（T26 第 1 批：原先返回空串，终局写不出原因）。
    if (type === 'RESOURCE_RATIO_AT_OR_BELOW') {
      return `${targetLabel}${text(condition?.resource) || '资源'}降至${displayNumber(number(condition?.threshold, 0) * 100)}%或以下`;
    }
    if (type === 'ATTACKS_ENDURED') {
      const count = Math.max(0, Math.floor(number(condition?.count, 0)));
      return `${targetLabel}接满${count > 0 ? `${count}次` : '约定次数的'}攻击`;
    }
    if (type === 'SPIRIT_RELEASED') return `${targetLabel}被逼出武魂`;
    if (type === 'HIT_SHARE_AT_OR_ABOVE') {
      return `${targetLabel}单次所受伤害达到生命上限的${displayNumber(number(condition?.threshold, 0) * 100)}%`;
    }
    if (type === 'GUARD_BROKEN') return `${targetLabel}被破防`;
    if (type === 'TRUCE') return '双方罢手';
    return '';
  }

  function latestSideIntent(decisions = [], sideUnits = [], directory = new Map(), terminal = {}, side = '', visibilityMode = 'PLAYER', audience = 'PLAYER') {
    if (terminal?.terminal === true) {
      const winner = text(terminal?.winner);
      const terminalReason = text(terminal?.terminalReason || terminal?.status);
      if (winner === 'draw') {
        const code = terminalOutcomeCode(terminal);
        if (code === 'TRUCE') return '双方罢手，本场平局，转入收势与战后确认';
        if (code === 'MUTUAL_EXHAUSTION') return '双方同时失去战斗能力，本次交锋停止并等待裁断';
        return code === 'TIME_LIMIT' || /TIME_LIMIT|回合上限/i.test(terminalReason)
          ? '达到回合上限，本次交锋停止，保留当前战况等待后续裁断'
          : '双方终止条件同时成立，本次交锋停止并等待裁断';
      }
      if (winner && side && terminalOutcomeCode(terminal) === 'TIME_LIMIT_HOLDOUT') {
        return winner === side
          ? '撑满回合上限，守住了赌约，转入收势与战后确认'
          : '没能在约定回合内出满攻击次数，赌约落败，停止继续行动';
      }
      if (winner && side) {
        return winner === side
          ? '已达成战斗目标，转入收势与战后确认'
          : '未能达成战斗目标，停止继续行动';
      }
      return '战斗已经结束，转入战后处置';
    }
    // 敌方打算（11-18 用户拍板）：战斗中给玩家的一侧不写对方的意图、胜算与围绕谁打，只说看不出来；给 AI 的照写。
    const concealment = enemyReasonConcealment(side, visibilityMode, terminal?.terminal === true, audience);
    if (concealment === 'ALL') return '对方的打算看不出来，只能从动作判断';
    const names = new Set(sideUnits.map(unit => unit.name));
    const latest = [...decisions].reverse().find(decision => names.has(publicEntityName(directory, decision?.actorId, decision?.actorId)));
    if (!latest) return '保留当前战术，等待下一次自然行动';
    /* 新估值的出招记录（T24 第 4 步）：引擎自己算出的意图与自估胜算，不是战报反推。 */
    if (latest?.reasonRecord?.intent && !latest.reasonRecord.error) {
      const win = Number(latest.reasonRecord.win);
      // 敌方自估胜算跟推导同口径（只给意图时不给胜算）；档位（11-18 用户拍板 TIER）下写档位。
      const winHidden = concealment === 'INTENT';
      const winText = !Number.isFinite(win) || winHidden ? ''
        : visibilityMode !== 'DEVELOPER' && reportOption('winDisplay', REPORT_WIN_DISPLAY) === 'TIER' ? `（自估局面：${winTier(win)}）` : `（自估胜算 ${Math.round(win * 100)}%）`;
      return `最近一手意图：${text(latest.reasonRecord.intent)}${winText}`;
    }
    const focus = publicEntityName(directory, latest?.teamIntent?.focusTarget, latest?.teamIntent?.focusTarget);
    const protect = publicEntityName(directory, latest?.teamIntent?.protectTarget, latest?.teamIntent?.protectTarget);
    if (protect) return `优先保护${protect}并降低下一次回应风险`;
    if (focus) return `继续围绕${focus}寻找有效推进`;
    return problemLabels[text(latest?.problems?.[0]?.problemId)]
      ? `继续处理${problemLabels[text(latest?.problems?.[0]?.problemId)]}`
      : '继续根据当前公开战况选择行动';
  }

  function buildFinalSummary(
    draft = {},
    roundOverview = [],
    directory = new Map(),
    terminalInterruptions = [],
    visibilityMode = 'PLAYER',
  ) {
    const snapshot = draft?.finalSnapshot || {};
    const terminal = projectTerminalResult(draft?.terminalResult || {}, visibilityMode, directory);
    const playerUnits = finalSide(snapshot, 'player', directory, visibilityMode);
    const enemyUnits = finalSide(snapshot, 'enemy', directory, visibilityMode);
    const summons = snapshotSummons(snapshot).map(unit => unitStateFromSnapshot(
      unit,
      text(unit?.side || unit?.阵营).toLowerCase().includes('enemy') ? 'enemy' : 'player',
      directory,
      visibilityMode,
    ));
    const includeResourcesInMetric = visibilityMode === 'DEVELOPER';
    const playerMetric = sideMetric(playerUnits, includeResourcesInMetric);
    const enemyMetric = sideMetric(enemyUnits, includeResourcesInMetric);
    const playerAverageHp = displayNumber(playerMetric.hpRatio * 100);
    const enemyAverageHp = displayNumber(enemyMetric.hpRatio * 100);
    const publicHpDelta = playerMetric.hpRatio - enemyMetric.hpRatio;
    const publicAliveDelta = playerMetric.alive - enemyMetric.alive;
    const publicRelation = publicAliveDelta === 0 && Math.abs(publicHpDelta) < 0.08
      ? '双方当前公开生命状态接近'
      : publicAliveDelta > 0 || (publicAliveDelta === 0 && publicHpDelta > 0)
        ? '我方当前公开生命状态更有利'
        : '敌方当前公开生命状态更有利';
    const advantage =
      `存活人数（HP仍大于0：我方${playerMetric.alive}/${playerMetric.total}，敌方${enemyMetric.alive}/${enemyMetric.total}）；` +
      `可行动人数（未死亡、未失去战斗力或昏迷：我方${playerMetric.combatReady}/${playerMetric.total}，敌方${enemyMetric.combatReady}/${enemyMetric.total}）；` +
      `平均生命比例（我方${playerAverageHp}%，敌方${enemyAverageHp}%）；${publicRelation}`;
    const recent = roundOverview.slice(-2);
    const recentPlayerDamage = recent.reduce((sum, row) => sum + number(row?.damageBySide?.player, 0), 0);
    const recentEnemyDamage = recent.reduce((sum, row) => sum + number(row?.damageBySide?.enemy, 0), 0);
    const trend = recentPlayerDamage === recentEnemyDamage
      ? '最近交锋的伤害交换接近'
      : recentPlayerDamage > recentEnemyDamage ? '最近交锋由我方取得更多有效伤害' : '最近交锋由敌方取得更多有效伤害';
    const risks = [];
    playerUnits.forEach(unit => {
      if (/死亡|失去战斗力|昏迷/.test(unit.actionState)) {
        risks.push(`${unit.name}已${unit.actionState}`);
      } else if (unit.hp / Math.max(1, unit.hpMax) <= 0.2 && unit.hp > 0) {
        risks.push(`${unit.name}生命已低于20%`);
      } else if (
        unit.resources.soulMax > 0 &&
        unit.resources.soul / unit.resources.soulMax <= 0.1
      ) {
        risks.push(`${unit.name}魂力接近耗尽`);
      }
    });
    if (terminal?.terminal === true) {
      risks.push('终局已确认，本场不再继续产生行动或伤害');
    } else {
      enemyUnits
        .filter(unit => !/死亡|失去战斗力|昏迷/.test(unit.actionState))
        .filter(unit => unit.hp > 0)
        .forEach(unit => {
          risks.push(`敌方仍有可行动威胁：${unit.name}`);
        });
    }
    if (!risks.length) risks.push('当前没有单位进入明确生命或魂力危机');
    const tacticalWindows = [];
    [...playerUnits, ...enemyUnits].forEach(unit => {
      if (unit.states.length) tacticalWindows.push(`${unit.name}仍受${unit.states.join('、')}影响`);
    });
    summons.filter(unit => unit.remainingWindows > 0).forEach(unit => tacticalWindows.push(`${unit.name}仍有${unit.remainingWindows}个召唤窗口`));
    if (!tacticalWindows.length) tacticalWindows.push('当前没有已公开的持续状态或召唤窗口');
    const decisions = Array.isArray(draft?.decisionAudit) ? draft.decisionAudit : [];
    const nextIntents = {
      player: latestSideIntent(decisions, playerUnits, directory, terminal, 'player', visibilityMode),
      enemy: latestSideIntent(decisions, enemyUnits, directory, terminal, 'enemy', visibilityMode),
    };
    const terminalDetail = terminalConditionText(terminal);
    const formatUnit = unit => {
      const resources = unit.resourceVisibility === 'HIDDEN'
        ? '，资源未公开'
        : `，魂力 ${displayNumber(unit.resources.soul)}/${displayNumber(unit.resources.soulMax)}，体力 ${displayNumber(unit.resources.stamina)}/${displayNumber(unit.resources.staminaMax)}，精神力 ${displayNumber(unit.resources.spirit)}/${displayNumber(unit.resources.spiritMax)}`;
      return `${unit.name} HP ${displayNumber(unit.hp)}/${displayNumber(unit.hpMax)}${resources}${unit.actionState && unit.actionState !== '战斗' ? `，行动状态：${unit.actionState}` : ''}${unit.states.length ? `，状态：${unit.states.join('、')}` : ''}`;
    };
    const terminalInterruptionText = terminal?.terminal === true && terminalInterruptions.length
      ? `终局收束：目标达成后，${terminalInterruptions.map(item => item.actorName).filter(Boolean).join('、')}尚未开始的行动已取消。`
      : '';
    const textSummary = [
      `战至第${number(draft?.actualRoundCount, 0)}回合，${terminalText(terminal)}${terminalDetail ? `，终局条件：${terminalDetail}` : ''}。`,
      `我方：${playerUnits.map(formatUnit).join('；') || '无可用单位'}。`,
      `敌方：${enemyUnits.map(formatUnit).join('；') || '无可用单位'}。`,
      `战局：${advantage}；${trend}。`,
      `下一意图：我方${nextIntents.player}；敌方${nextIntents.enemy}。`,
      terminalInterruptionText,
      `最大风险：${risks[0]}。`,
    ].filter(Boolean).join('\n');
    return {
      terminalResult: terminal,
      headline: terminalText(terminal),
      terminalDetail,
      roundCount: number(draft?.actualRoundCount, 0),
      sides: {
        player: { units: playerUnits, metric: playerMetric },
        enemy: { units: enemyUnits, metric: enemyMetric },
      },
      summons,
      advantage,
      trend,
      risks,
      terminalInterruptions: terminalInterruptions.map(cloneValue),
      tacticalWindows,
      nextIntents,
      text: textSummary,
    };
  }

  /* 出招理由（新估值的出招记录，T24 第 4 步）：带记录的决策，一条一行（意图、自估胜算、对次优手的主导分项差），
     按可见性投影（敌方不给次优手是什么招；战斗中敌方只给意图），每行已在决策层限长并标明截断。
     范围（REPORT_AI_REASON_SCOPE，拍板 2）：LAST_TWO_ROUNDS 最后两回合至多 RECENT_REASON_LIMIT 条（默认）；
     KEY_PER_ROUND 每回合一手——意图和这名行动者上一手不同的优先，其次主导分项差最大的；ALL 全部。
     依据（T26 第 3 批）：这一手 factRefs 指向的机制事实摘要（交手约定已在 mechanicFacts 里，不重复），放在 basis。 */
  const RECENT_REASON_LIMIT = 6;
  // 读者是 AI（aiStructuredSummary）：敌方的意图、理由、依据、档位胜算都给，战斗中也给（11-18 用户拍板）。
  function recentReasonLines(draft = {}, directory = new Map(), visibilityMode = 'PLAYER', decisionRefs = new Map(), factsById = new Map()) {
    const battleOver = draft?.terminalResult?.terminal === true;
    const rows = (Array.isArray(draft?.decisionAudit) ? draft.decisionAudit : [])
      .filter(decision => decision?.reasonRecord && !decision.reasonRecord.error && text(decision.reasonRecord.aiLine))
      .map(decision => {
        const side = text(entityEntry(directory, decision?.actorId)?.side);
        const projected = publicReasonRecord({ ...decision.reasonRecord, factRefs: decisionRefs.get(decision) || [] }, side, visibilityMode, battleOver, 'AI');
        const lead = Math.abs(number(decision.reasonRecord?.lead?.[0]?.d, 0));
        const basis = unique((projected?.factRefs || []).map(id => factsById.get(id))
          .filter(fact => fact && text(fact?.mechanic?.kind) !== 'ENGAGEMENT_TERMS').map(fact => text(fact.summary)).filter(Boolean));
        return { decision, round: number(decision?.round, 0), actorId: text(decision?.actorId), intent: text(projected?.intent), lead,
          actor: publicEntityName(directory, decision?.actorId, decision?.actorId), line: text(projected?.aiLine), basis };
      })
      .filter(row => row.line);
    if (!rows.length) return [];
    const scope = reportOption('aiReasonScope', REPORT_AI_REASON_SCOPE);
    let picked;
    if (scope === 'ALL') picked = rows;
    else if (scope === 'KEY_PER_ROUND') {
      const lastIntent = new Map();
      const byRound = new Map();
      for (const row of rows) {
        const changed = !!row.intent && lastIntent.has(row.actorId) && lastIntent.get(row.actorId) !== row.intent || !lastIntent.has(row.actorId);
        if (row.intent) lastIntent.set(row.actorId, row.intent);
        const best = byRound.get(row.round);
        const better = !best || (changed && !best.changed) || (changed === best.changed && row.lead > best.lead);
        if (better) byRound.set(row.round, { ...row, changed });
      }
      picked = [...byRound.values()].sort((left, right) => left.round - right.round);
    } else {
      const lastRound = Math.max(...rows.map(row => row.round));
      picked = rows.filter(row => row.round >= lastRound - 1).slice(-RECENT_REASON_LIMIT);
    }
    return picked.map(row => ({ round: row.round, actor: row.actor, line: row.line, ...(row.basis.length ? { basis: row.basis } : {}) }));
  }

  /* 给 AI 的机制事实（T26 第 3 批）：本场约定、胜负进度、罢手状态，每类一句，取本次结算里最近的一条；
     和玩家同口径（摘要已按 REPORT_VISIBILITY 投影），没有就不出这一类。 */
  function aiMechanicFacts(factRegistry = []) {
    const latest = kinds => [...factRegistry].reverse().find(fact => kinds.includes(text(fact?.mechanic?.kind)) && text(fact?.summary)) || null;
    const terms = latest(['ENGAGEMENT_TERMS']);
    // 胜负进度：破了防就写破防；否则写最近的出手计数；只有破防判定没有计数（单是破防赌约）时写最近一次破防判定。
    const broken = [...factRegistry].reverse().find(fact => text(fact?.mechanic?.kind) === 'GUARD_BREAK' && text(fact?.mechanic?.phase) === 'broken') || null;
    const progress = broken || latest(['OBJECTIVE_PROGRESS']) || latest(['GUARD_BREAK']);
    const truce = latest(['TRUCE']);
    // 站位（两档距离 T25，用户 11-18 第 10 条）：开场站位，加最近三次站位变化（后撤、前压、突进、追击、位移挪动）。
    const opening = factRegistry.find(fact => text(fact?.mechanic?.kind) === 'POSITION' && text(fact?.mechanic?.phase) === 'opening' && text(fact?.summary));
    const moves = factRegistry.filter(fact => text(fact?.mechanic?.kind) === 'POSITION' && text(fact?.mechanic?.phase) !== 'opening' && text(fact?.summary)).slice(-3);
    const position = [opening, ...moves].filter(Boolean).map(fact => text(fact.summary)).join('；');
    return {
      ...(terms ? { terms: text(terms.summary) } : {}),
      ...(progress ? { progress: text(progress.summary) } : {}),
      ...(truce ? { truce: text(truce.summary) } : {}),
      ...(position ? { position } : {}),
    };
  }

  function buildAiSummaryInput(finalSummary = {}, roundOverview = [], recentReasons = [], truceResponse = '', mechanicFacts = {}, aiNextIntents = null) {
    const compactUnit = unit => ({
      name: unit.name,
      hp: unit.hp,
      hpMax: unit.hpMax,
      shield: unit.shield,
      resourceVisibility: unit.resourceVisibility,
      resources: unit.resourceVisibility === 'HIDDEN' ? null : cloneValue(unit.resources),
      states: [...unit.states],
      actionState: unit.actionState,
    });
    return {
      terminalResult: cloneValue(finalSummary?.terminalResult || {}),
      actualRoundCount: number(finalSummary?.roundCount, 0),
      sides: {
        player: (finalSummary?.sides?.player?.units || []).map(compactUnit),
        enemy: (finalSummary?.sides?.enemy?.units || []).map(compactUnit),
      },
      summons: (finalSummary?.summons || []).map(unit => ({
        name: unit.name,
        side: unit.side,
        hostName: unit.hostName,
        remainingWindows: unit.remainingWindows,
      })),
      advantage: text(finalSummary?.advantage),
      trend: text(finalSummary?.trend),
      risks: [...(finalSummary?.risks || [])],
      tacticalWindows: [...(finalSummary?.tacticalWindows || [])],
      // 给 AI 的下一意图（敌方那侧也写，11-18 用户拍板）；玩家看的 finalSummary.nextIntents 战中不写敌方打算。
      nextIntents: cloneValue(aiNextIntents || finalSummary?.nextIntents || {}),
      recentRoundSummaries: roundOverview.slice(-3).map(row => ({ round: row.round, summary: row.summary })),
      recentReasons: (Array.isArray(recentReasons) ? recentReasons : []).map(row => ({ round: row.round, actor: row.actor, line: row.line,
        ...(Array.isArray(row.basis) && row.basis.length ? { basis: row.basis.map(text) } : {}) })),
      // 罢手的同意与拒绝（拍板 9）：只放一句事实，没有就不出这个字段。
      ...(text(truceResponse) ? { truceResponse: text(truceResponse) } : {}),
      // 本场约定、胜负进度、罢手状态（T26 第 3 批），每类一句。
      ...(mechanicFacts && Object.keys(mechanicFacts).length ? { mechanicFacts: cloneValue(mechanicFacts) } : {}),
    };
  }

  const playerDecisionStageLabels = Object.freeze({
    候选生成: '可用行动',
    硬排除: '排除不可行动作',
    非支配筛选: '保留有真实取舍的方案',
    选择: '最终选择',
  });
  function publicDecisionStage(stage = {}, visibilityMode = 'PLAYER') {
    const label = text(stage?.stage);
    return {
      stage: visibilityMode === 'DEVELOPER' ? label : playerDecisionStageLabels[label] || (/[\u3400-\u9fff]/.test(label) ? label : '未收录判定阶段'),
      before: typeof stage?.before === 'number' && Number.isInteger(stage.before) && stage.before >= 0 ? stage.before : null,
      after: typeof stage?.after === 'number' && Number.isInteger(stage.after) && stage.after >= 0 ? stage.after : null,
      droppedReasons: (Array.isArray(stage?.droppedReasons) ? stage.droppedReasons : []).map(reason => ({
        reason: text(reason?.reason || reason?.reasonPlayerText || reason?.reasonText),
        count: typeof reason?.count === 'number' && Number.isInteger(reason.count) && reason.count >= 0 ? reason.count : null,
      })).filter(reason => reason.reason),
    };
  }
  const publicGeneralActionKinds = new Set([
    'BASIC_ATTACK',
    'DEFEND',
    'EVADE',
    'PASS_OPPORTUNITY',
    'WITHDRAW',
    'OBSERVE',
    'COUNTER_DECLINE',
  ]);
  const playerActionKindDescriptions = Object.freeze({
    BASIC_ATTACK: '普通攻击直接争取生命优势',
    DEFEND: '防御能在命中时减轻承伤',
    EVADE: '闪避成功时能完全避开来袭',
    PASS_OPPORTUNITY: '让过行动不建立动作效果',
    WITHDRAW: '认输或撤离，离开这一场战斗',
    OBSERVE: '观察以获取可见信息为主',
    COUNTER_DECLINE: '放弃反击会保留当前状态但不造成回应效果',
    RELEASE_SKILL: '技能按其公开效果改变当前局面',
  });

  function isIncomingMitigationAction(actionKind = '') {
    return ['DEFEND', 'EVADE'].includes(text(actionKind).toUpperCase());
  }

  function isLinearDecisionTrace(trace = {}) {
    const engineLabel = text(trace && (trace.decisionEngine || trace.engineLabel)).toUpperCase();
    if (engineLabel === 'R9V2_LINEAR' || engineLabel === 'LINEAR_SCORE_V1' || engineLabel.endsWith('_LINEAR')) {
      return true;
    }
    const decomposition = trace && trace.linearDecomposition;
    return Boolean(decomposition && typeof decomposition === 'object' && !Array.isArray(decomposition));
  }

  function compareDecisionCandidates(selected = {}, alternative = {}, includeValueTradeoffs = true, options = {}) {
    const allowFutureCategory = options.allowFutureCategory !== false;
    const directReason = text(alternative?.reasonPlayerText || alternative?.reasonText);
    if (directReason) return { reason: directReason, categories: allowFutureCategory ? ['future'] : [] };

    const selectedAdvantages = [];
    const alternativeAdvantages = [];
    const categories = new Set();
    const epsilon = 1e-9;
    if (includeValueTradeoffs) {
      const dimensions = [
        ['objectiveUtilityHEPP', true, '对当前目标的预期推进更高', 'objective'],
        ['informationValueHEPP', true, '能带来更多可观察信息', 'future'],
        ['assetReserve', true, '保留的资源余量更多', 'resource'],
        ['survivalLowerBound', true, '最坏情况下的生存底线更高', 'risk'],
        ['worstTailLossHEPP', false, '灾难性结果的风险更低', 'risk'],
        ['discardedOverkillPP', false, '无效的过量效果更少', 'objective'],
      ];
      dimensions.forEach(([key, higherIsBetter, label, category]) => {
        if (!allowFutureCategory && key === 'informationValueHEPP') return;
        const selectedValue = number(selected?.tradeoffVector?.[key], 0);
        const alternativeValue = number(alternative?.tradeoffVector?.[key], 0);
        if (Math.abs(selectedValue - alternativeValue) <= epsilon) return;
        const selectedIsBetter = higherIsBetter
          ? selectedValue > alternativeValue
          : selectedValue < alternativeValue;
        const selectedMitigation = isIncomingMitigationAction(selected?.actionKind);
        const alternativeMitigation = isIncomingMitigationAction(alternative?.actionKind);
        const displayLabel = key === 'objectiveUtilityHEPP'
          ? selectedMitigation && alternativeMitigation
            ? '对来袭损失的改善更高'
            : selectedMitigation || alternativeMitigation
              ? '目标结果取舍更有利'
              : label
          : label;
        (selectedIsBetter ? selectedAdvantages : alternativeAdvantages).push(displayLabel);
        categories.add(category);
      });
    }

    const clauses = [];
    if (selectedAdvantages.length) clauses.push(`所选方案${selectedAdvantages.join('、')}`);
    if (alternativeAdvantages.length) clauses.push(`替代方案${alternativeAdvantages.join('、')}`);
    const selectedTargets = unique(selected?.targetNames || []);
    const alternativeTargets = unique(alternative?.targetNames || []);
    if (
      text(selected?.actionKind) !== text(alternative?.actionKind) ||
      text(selected?.actionName) !== text(alternative?.actionName)
    ) {
      const selectedDescription = text(playerActionKindDescriptions[text(selected?.actionKind)]);
      const alternativeDescription = text(playerActionKindDescriptions[text(alternative?.actionKind)]);
      clauses.push(
        selectedDescription && alternativeDescription
          ? selectedDescription === alternativeDescription
            ? `两项动作名称不同，公开效果需分别比较（所选：${text(selected?.actionName)}；替代：${text(alternative?.actionName)}）`
            : `${selectedDescription}；${alternativeDescription}`
          : `动作不同（所选：${text(selected?.actionName)}；替代：${text(alternative?.actionName)}）`,
      );
      if (allowFutureCategory) categories.add('future');
    } else if (JSON.stringify(selectedTargets) !== JSON.stringify(alternativeTargets)) {
      clauses.push(
        `目标选择不同（所选：${selectedTargets.join('、') || '无指定目标'}；替代：${alternativeTargets.join('、') || '无指定目标'}）`,
      );
      categories.add('objective');
    }
    if (!clauses.length) clauses.push('两者在当前公开信息下的目标推进、风险和资源取舍接近');
    return { reason: clauses.join('；'), categories: [...categories] };
  }

  const decisionComparisonDimensions = Object.freeze([
    ['goalUtilityDelta', 'publicProjection', '目标推进差', '目标百分点', 'objective-progress', true],
    ['informationValue', 'publicProjection', '观察收益差', '目标百分点', 'observation-value', true],
    ['survivalLowerBound', 'tradeoffVector', '生存底线差', '%', 'survival-floor', true],
    ['assetReserve', 'tradeoffVector', '资源余量差', '%', 'resource-reserve', true],
    ['worstTailLossHEPP', 'tradeoffVector', '灾难分支损失差', '目标百分点', 'tail-risk', false],
    ['discardedOverkillPP', 'tradeoffVector', '阈值过量差', '生命百分点', 'threshold-overflow', false],
  ]);

  function comparePublicAlternativeRows(left = {}, right = {}) {
    const leftVector = left?.tradeoffVector || {};
    const rightVector = right?.tradeoffVector || {};
    return Number(right?.pareto === true) - Number(left?.pareto === true) ||
      number(rightVector?.objectiveUtilityHEPP, 0) - number(leftVector?.objectiveUtilityHEPP, 0) ||
      number(rightVector?.informationValueHEPP, 0) - number(leftVector?.informationValueHEPP, 0) ||
      number(rightVector?.survivalLowerBound, 0) - number(leftVector?.survivalLowerBound, 0) ||
      number(rightVector?.assetReserve, 0) - number(leftVector?.assetReserve, 0) ||
      number(leftVector?.worstTailLossHEPP, 0) - number(rightVector?.worstTailLossHEPP, 0) ||
      number(leftVector?.discardedOverkillPP, 0) - number(rightVector?.discardedOverkillPP, 0) ||
      compareUtf16(left?.candidateId, right?.candidateId);
  }

  function publicAlternativeDistance(left = {}, right = {}) {
    const leftVector = left?.tradeoffVector || {};
    const rightVector = right?.tradeoffVector || {};
    const keys = [
      'objectiveUtilityHEPP',
      'informationValueHEPP',
      'assetReserve',
      'survivalLowerBound',
      'worstTailLossHEPP',
      'discardedOverkillPP',
    ];
    const vectorDistance = keys.reduce((sum, key) => {
      const scale = Math.max(
        1,
        Math.abs(number(leftVector?.[key], 0)),
        Math.abs(number(rightVector?.[key], 0)),
      );
      return sum + Math.abs(number(leftVector?.[key], 0) - number(rightVector?.[key], 0)) / scale;
    }, 0);
    const leftTargets = unique(left?.targetNames || []).sort().join('|');
    const rightTargets = unique(right?.targetNames || []).sort().join('|');
    return vectorDistance +
      Number(text(left?.actionKind) !== text(right?.actionKind)) +
      Number(leftTargets !== rightTargets);
  }

  /*
   * PLAYER 与 REVIEW 必须看到同一组替代方案。
   * 先保留可行方案，再用正式向量选取最有代表性的第二项；可行项不足时才补排除项，
   * 这样“原始数值较高但机械不可兑现”的动作会带着安全原因出现，而不会伪装成可选动作。
   */
  function selectPublicAlternativeRows(selectedCandidate, consideredCandidates = [], excludedCandidates = []) {
    const viable = [...consideredCandidates].sort(comparePublicAlternativeRows);
    const chosen = [];
    if (viable.length) {
      chosen.push(viable[0]);
      if (viable.length > 1) {
        const first = viable[0];
        const second = viable
          .slice(1)
          .sort((left, right) =>
            (publicAlternativeDistance(right, selectedCandidate) + publicAlternativeDistance(right, first)) -
            (publicAlternativeDistance(left, selectedCandidate) + publicAlternativeDistance(left, first)) ||
            comparePublicAlternativeRows(left, right),
          )[0];
        if (second) chosen.push(second);
      }
    }
    if (chosen.length < 2) {
      chosen.push(
        ...[...excludedCandidates]
          .sort(comparePublicAlternativeRows)
          .slice(0, 2 - chosen.length),
      );
    }
    return chosen.slice(0, 2);
  }

  function decisionProjectionNumbers(
    explanationId,
    selectedCandidate,
    comparisonRows,
    visibilityMode,
    publicEvidenceAvailable,
  ) {
    if (!publicEvidenceAvailable) return [];
    const round = value => Number(number(value, 0).toFixed(4));
    const selectedIsIncomingMitigation = isIncomingMitigationAction(selectedCandidate?.actionKind);
    const selectedProjection = selectedCandidate?.publicProjection || {};
    const immediateMechanicalProjection =
      text(selectedProjection?.scope).toUpperCase() === 'IMMEDIATE_MECHANICAL';
    const token = ({ key, label, value, unit, subject, operation, operands, rule, consequence }) => {
      const sourceFactId = `${explanationId}:prediction:${key}`;
      return {
        tokenId: `${sourceFactId}:number`,
        displayName: label,
        label,
        value: round(value),
        unit,
        subject,
        sourceName: immediateMechanicalProjection
          ? '行动时公开机械事实'
          : '决策时公开路线推演',
        sourceType: 'DECISION_TIME_PUBLIC_PROJECTION',
        operation,
        sourceEventId: explanationId,
        sourceFactId,
        visibility: visibilityMode,
        operands: operands.map(operand => ({
          ...operand,
          value: round(operand.value),
          unit,
        })),
        derivationRule: rule,
        tacticalConsequence: consequence,
      };
    };
    const selectedGoal = number(selectedProjection?.expectedCandidateUtility, 0);
    const noOpGoal = number(selectedProjection?.expectedNoOpUtility, 0);
    const goalDelta = selectedGoal - noOpGoal;
    const selectedGoalLabel = immediateMechanicalProjection
      ? '相对不行动的即时公开目标进度'
      : selectedIsIncomingMitigation
      ? '相对不应对的来袭损失改善'
      : '相对不行动的目标推进';
    const selectedGoalOperand = immediateMechanicalProjection
      ? '所选方案的即时公开目标进度'
      : selectedIsIncomingMitigation
      ? '所选应对方案的目标结果预估'
      : '所选方案的目标轨迹预估';
    const noOpGoalOperand = immediateMechanicalProjection
      ? '不行动的即时公开目标进度'
      : selectedIsIncomingMitigation
      ? '不应对的目标结果预估'
      : '不行动的目标轨迹预估';
    const selectedGoalRule = immediateMechanicalProjection
      ? '所选方案的即时公开目标进度 - 不行动的即时公开目标进度'
      : selectedIsIncomingMitigation
      ? '所选应对方案的目标结果预估 - 不应对的目标结果预估'
      : '所选方案的目标轨迹预估 - 不行动的目标轨迹预估';
    const selectedGoalConsequence = immediateMechanicalProjection
      ? goalDelta > 0
        ? '正值表示按行动当时可见的机械事实直接推进当前目标；不含后续路线价值'
        : goalDelta < 0
          ? '负值表示按行动当时可见的机械事实使当前目标进度倒退；不含后续路线价值'
          : '表示这次行动没有直接改变公开目标进度；其后续控制、资源或路线价值另行判断'
      : selectedIsIncomingMitigation
      ? goalDelta > 0
        ? '正值表示预计减少来袭造成的损失或失败风险'
        : goalDelta < 0
          ? '负值表示预计承受更多来袭损失或失败风险'
          : '预计不改变来袭造成的损失或失败风险'
      : goalDelta > 0
        ? '正值表示预计推进当前目标'
        : goalDelta < 0
          ? '负值表示预计使当前目标倒退'
          : '预计不改变当前目标进度';
    const numbers = [token({
      key: 'selected-objective-progress',
      label: selectedGoalLabel,
      value: goalDelta,
      unit: '目标百分点',
      subject: '所选方案',
      operation: 'SUBTRACT',
      operands: [
        { name: selectedGoalOperand, value: selectedGoal },
        { name: noOpGoalOperand, value: noOpGoal },
      ],
      rule: selectedGoalRule,
      consequence: selectedGoalConsequence,
    })];
    const informationValue = number(selectedProjection?.informationValue, 0);
    if (informationValue > 1e-9) {
      numbers.push(token({
        key: 'selected-combined-benefit',
        label: '含观察收益的综合预期',
        value: goalDelta + informationValue,
        unit: '目标百分点',
        subject: '所选方案',
        operation: 'ADD',
        operands: [
          { name: selectedGoalLabel, value: goalDelta },
          { name: '观察带来的后续判断收益', value: informationValue },
        ],
        rule: `${selectedGoalLabel} + 观察带来的后续判断收益`,
        consequence: '观察结果可在后续行动中改变可选路线',
      }));
    }
    comparisonRows
      .filter(row => text(row?.candidate?.status) !== 'EXCLUDED')
      .forEach((row, alternativeIndex) => {
        const alternative = row.candidate;
        const alternativeName = text(alternative?.name || `替代方案${alternativeIndex + 1}`);
        decisionComparisonDimensions.forEach(([
          key,
          owner,
          label,
          unit,
          sourceKey,
          higherIsBetter,
        ]) => {
        const selectedValue = number(selectedCandidate?.[owner]?.[key], 0);
        const alternativeValue = number(alternative?.[owner]?.[key], 0);
        const difference = selectedValue - alternativeValue;
        if (Math.abs(difference) <= 1e-9) return;
        const selectedFavored = higherIsBetter ? difference > 0 : difference < 0;
        const alternativeIsIncomingMitigation = isIncomingMitigationAction(alternative?.actionKind);
        const comparisonSemanticRole = selectedIsIncomingMitigation && alternativeIsIncomingMitigation
          ? 'INCOMING_MITIGATION'
          : selectedIsIncomingMitigation || alternativeIsIncomingMitigation
            ? 'MIXED_OBJECTIVE'
            : 'DIRECT_OBJECTIVE';
        const comparisonLabel = key === 'goalUtilityDelta'
          ? comparisonSemanticRole === 'INCOMING_MITIGATION'
            ? '来袭损失改善差'
            : comparisonSemanticRole === 'MIXED_OBJECTIVE'
              ? '目标结果差'
              : label
          : label;
        const comparisonConsequence = comparisonSemanticRole === 'INCOMING_MITIGATION'
          ? selectedFavored
            ? '正值表示所选应对预计减少更多来袭损失或失败风险'
            : `正值表示${alternativeName}预计减少更多来袭损失或失败风险`
          : selectedFavored
            ? '该维度更支持所选方案'
            : `该维度更支持${alternativeName}`;
        numbers.push(token({
          key: `alternative-${alternativeIndex + 1}-${sourceKey}`,
          label: comparisonLabel,
          value: difference,
          unit,
            subject: `所选方案与${alternativeName}`,
            operation: 'SUBTRACT',
            operands: [
              { name: '所选方案', value: selectedValue },
              { name: alternativeName, value: alternativeValue },
            ],
            rule: `所选方案 - ${alternativeName}`,
            consequence: comparisonConsequence,
          }));
        });
      });
    return numbers;
  }

  /* 自估胜算的档位（拍板 4，REPORT_WIN_DISPLAY = 'TIER'）：按自估胜算分五档；开发视图仍给精确数字。 */
  const winTierLabels = Object.freeze([[0.8, '稳占上风'], [0.6, '占优'], [0.4, '势均力敌'], [0.2, '处于劣势'], [-Infinity, '危急']]);
  function winTier(win) {
    const value = Number(win);
    return Number.isFinite(value) ? winTierLabels.find(([floor]) => value >= floor)[1] : '';
  }
  function winDisplayLine(line = '', win = null, visibilityMode = 'PLAYER') {
    if (visibilityMode === 'DEVELOPER' || reportOption('winDisplay', REPORT_WIN_DISPLAY) !== 'TIER') return line;
    const tier = winTier(win);
    return text(line).replace(/自估胜算 (?:\d+%|未知)/u, tier ? `自估局面：${tier}` : '自估局面：未知');
  }

  /* 敌方推导对这一读者藏到什么程度（11-18 用户拍板）：'ALL' 一概不给（意图、推导、胜算都没有）| 'INTENT' 只给意图 | 'NONE' 不藏。
     audience 'AI'（aiStructuredSummary）：敌方意图和理由都给，战斗中也给（用户「AI 能看敌方意图和理由」）；开发视图不藏。 */
  function enemyReasonConcealment(actorSide = '', visibilityMode = 'PLAYER', battleOver = false, audience = 'PLAYER') {
    if (visibilityMode === 'DEVELOPER' || audience === 'AI' || actorSide !== 'enemy') return 'NONE';
    const mode = REPORT_VISIBILITY.enemyReasoning;
    if (mode === 'FULL') return 'NONE';
    if (mode === 'INTENT_ONLY') return 'INTENT';
    if (battleOver === true) return 'NONE';
    return mode === 'INTENT_UNTIL_END' ? 'INTENT' : 'ALL';
  }

  /* 出招记录的可见投影：玩家看得到己方的完整推导；敌方战斗中一概不给（HIDDEN_UNTIL_END），结束后给选中手的推导，
     次优手是什么招不给（那是没亮出来的底牌，给 AI 也写「另一方案」）。
     factRefs（T26 第 3 批）：这一手依据的机制事实 id，跟推导同口径可见（敌方推导不可见时也不给）。 */
  function publicReasonRecord(record = null, actorSide = '', visibilityMode = 'PLAYER', battleOver = false, audience = 'PLAYER') {
    if (!record || typeof record !== 'object' || record.error) return null;
    const concealment = enemyReasonConcealment(actorSide, visibilityMode, battleOver, audience);
    if (concealment === 'ALL') return null;
    const refs = (Array.isArray(record.factRefs) ? record.factRefs : []).map(text).filter(Boolean);
    const tierMode = visibilityMode !== 'DEVELOPER' && reportOption('winDisplay', REPORT_WIN_DISPLAY) === 'TIER';
    const winOut = win => tierMode ? null : win ?? null;
    const tierOut = win => tierMode && Number.isFinite(Number(win)) && win !== null ? { winTier: winTier(win) } : {};
    if (visibilityMode === 'DEVELOPER' || actorSide !== 'enemy') {
      return { intent: text(record.intent), win: winOut(record.win), ...tierOut(record.win), aiLine: formatTextNumbers(winDisplayLine(text(record.aiLine), record.win, visibilityMode)),
        derivation: (record.derivation || []).map(line => formatTextNumbers(text(line))), factRefs: refs };
    }
    // 敌方只给意图（INTENT_UNTIL_END 战中、INTENT_ONLY 始终）：选了哪手、意图，没有推导与胜算。
    if (concealment === 'INTENT') {
      return { intent: text(record.intent), win: null, aiLine: formatTextNumbers(text(record.aiLine).split('；')[0]), derivation: [], factRefs: [] };
    }
    const runner = text(record?.runnerUp?.label);
    const hide = line => runner ? text(line).split(runner).join('另一方案') : text(line);
    const cut = (record.derivation || []).findIndex(line => /^(次优|最优)【/.test(text(line)));
    return { intent: text(record.intent), win: winOut(record.win), ...tierOut(record.win), aiLine: formatTextNumbers(winDisplayLine(hide(record.aiLine), record.win, visibilityMode)),
      derivation: (cut >= 0 ? record.derivation.slice(0, cut) : record.derivation || []).map(line => formatTextNumbers(text(line))), factRefs: refs };
  }

  function projectDecisionTraceForVisibility(
    trace = {},
    visibilityMode = 'PLAYER',
    actorSide = '',
    battleOver = false,
    actorId = '',
  ) {
    if (visibilityMode === 'DEVELOPER') return cloneValue(trace);
    const visibleCandidates = (Array.isArray(trace?.candidates) ? trace.candidates : [])
      .filter(candidate =>
        actorSide !== 'enemy' ||
        text(candidate?.status) === 'SELECTED' ||
        publicGeneralActionKinds.has(text(candidate?.actionKind))
      );
    return {
      candidateCount: actorSide === 'enemy'
        ? visibleCandidates.length
        : Math.max(0, number(trace?.candidateCount, 0)),
      candidates: visibleCandidates.map(candidate => ({
        name: concealFeintName(text(candidate?.name), { actorId }),
        targetNames: unique(candidate?.targetNames || []).map(text).filter(Boolean),
        status: text(candidate?.status),
        reason: text(candidate?.reasonPlayerText),
      })),
      narrowing: actorSide === 'enemy'
        ? []
        : (Array.isArray(trace?.narrowing) ? trace.narrowing : []).map(stage => publicDecisionStage(stage)),
      reasonRecord: publicReasonRecord(trace?.reasonRecord, actorSide, visibilityMode, battleOver),
    };
  }

  function projectNarrativeChainForVisibility(
    narrativeChain = [],
    visibilityMode = 'PLAYER',
    directory = new Map(),
    battleOver = false,
  ) {
    return (Array.isArray(narrativeChain) ? narrativeChain : []).map(node => {
      const projected = cloneValue(node);
      // 推演对账是 AI 的推导：战斗中只给开发视图（用户 11-18：战斗中不透露），结束后各视图都有。
      if (visibilityMode !== 'DEVELOPER' && !battleOver) delete projected.raceReconciliation;
      // 决策编号与计入的事件编号是内部串，只给开发视图下钻。
      else if (visibilityMode !== 'DEVELOPER' && Array.isArray(projected.raceReconciliation)) projected.raceReconciliation = projected.raceReconciliation.map(({ factIds, opportunityId, ...row }) => row);
      const primaryActorSide = text(entityEntry(directory, node?.actorId)?.side);
      projected.decision = node?.decision
        ? projectDecisionTraceForVisibility(node.decision, visibilityMode, primaryActorSide, battleOver, text(node?.actorId))
        : null;
      if (projected.action && typeof projected.action === 'object') projected.action.name = concealFeintName(text(projected.action.name), { actorId: text(node?.actorId) });
      projected.decisions = (Array.isArray(node?.decisions) ? node.decisions : []).map(row => {
        const actorId = text(row?.actorId);
        return {
          actorId,
          actorName: text(row?.actorName),
          isPrimary: row?.isPrimary === true,
          kind: text(row?.kind),
          trace: projectDecisionTraceForVisibility(
            row?.trace || {},
            visibilityMode,
            text(entityEntry(directory, actorId)?.side),
            battleOver,
            actorId,
          ),
          lostOpportunityReason: text(row?.lostOpportunityReason),
        };
      });
      return projected;
    });
  }

  function buildDecisionTimeExplanations(
    narrativeChain = [],
    visibilityMode = 'PLAYER',
    directory = new Map(),
  ) {
    let explanationIndex = 0;
    return (Array.isArray(narrativeChain) ? narrativeChain : []).flatMap(node => {
      const decisionRows = Array.isArray(node?.decisions) && node.decisions.length
        ? node.decisions
        : node?.decision
          ? [{ actorId: node?.actorId, actorName: node?.actorName, kind: 'CHOICE', trace: node.decision }]
          : [];
      return decisionRows.map(row => {
        const trace = row?.trace && typeof row.trace === 'object' ? row.trace : {};
        const actorId = text(row?.actorId || node?.actorId);
        const actorSide = text(entityEntry(directory, actorId)?.side);
        const hideEnemyPrivateCandidates = visibilityMode !== 'DEVELOPER' && actorSide === 'enemy';
        const candidates = (Array.isArray(trace?.candidates) ? trace.candidates : [])
          .filter(candidate =>
            !hideEnemyPrivateCandidates ||
            text(candidate?.status) === 'SELECTED' ||
            publicGeneralActionKinds.has(text(candidate?.actionKind))
          );
        const selectedCandidate = candidates.find(candidate =>
          text(candidate?.status).toUpperCase() === 'SELECTED'
        ) || null;
        const consideredCandidates = candidates
          .filter(candidate => text(candidate?.status).toUpperCase() === 'CONSIDERED')
          .sort((left, right) => {
            const leftRank = Number.isFinite(Number(left?.rank)) ? Number(left.rank) : -Infinity;
            const rightRank = Number.isFinite(Number(right?.rank)) ? Number(right.rank) : -Infinity;
            return rightRank - leftRank;
          });
        const excludedCandidates = candidates.filter(candidate =>
          text(candidate?.status).toUpperCase() === 'EXCLUDED'
        );
        const decisionKind = text(row?.kind || 'CHOICE');
        const steps = Array.isArray(node?.settlement?.steps) ? node.settlement.steps : [];
        const primaryDecision = row?.isPrimary === true ||
          (!Object.hasOwn(row, 'isPrimary') && actorId === text(node?.actorId));
        const anchorFactId = text(row?.anchorFactId);
        const anchorEventKind = text(row?.anchorEventKind);
        const anchorActionId = text(row?.anchorActionId);
        const actionScopedAnchor =
          ['action_start', 'charge_start'].includes(anchorEventKind) &&
          Boolean(anchorActionId);
        const stepBelongsToDecision = step => {
          if (actionScopedAnchor) {
            return [step?.actionId, step?.sourceActionId]
              .map(text)
              .some(actionId => actionId === anchorActionId);
          }
          return anchorFactId ? text(step?.factId) === anchorFactId : true;
        };
        const ownedSteps = steps.filter(step => {
          const stepActorId = text(step?.actorId);
          const eventKind = text(step?.eventKind);
          if (!stepBelongsToDecision(step)) return false;
          if (decisionKind === 'LOST_OPPORTUNITY') {
            return stepActorId === actorId &&
              ['lost_opportunity', 'blocked_action'].includes(eventKind);
          }
          if (primaryDecision) return stepActorId === actorId && step?.byResponder !== true;
          return stepActorId === actorId && step?.byResponder === true;
        });
        const actualNumericTokens = ownedSteps.flatMap(step =>
          Array.isArray(step?.numericTokens)
            ? step.numericTokens.map(token => cloneValue(token))
            : []
        );
        const selectedName = decisionKind === 'LOST_OPPORTUNITY'
          ? '未能行动'
          : text(
              selectedCandidate?.name ||
              node?.action?.name ||
              node?.settlement?.declarationSummary ||
              '未记录动作',
            );
        const includeValueTradeoffs = visibilityMode === 'DEVELOPER' || actorSide === 'player';
        const formalAlternativeIds = new Set(
          Array.isArray(trace?.formalAlternativeCandidateIds)
            ? trace.formalAlternativeCandidateIds.map(text).filter(Boolean)
            : [],
        );
        const alternativeCandidates = decisionKind === 'LOST_OPPORTUNITY'
          ? candidates.filter(candidate => text(candidate?.actionKind) !== 'PASS_OPPORTUNITY')
          : trace?.alternativeSelection === 'FORMAL'
            ? candidates.filter(candidate => formalAlternativeIds.has(text(candidate?.candidateId)))
            : candidates.filter(candidate => candidate?.pareto !== false);
        const alternativeConsideredCandidates = alternativeCandidates.filter(candidate =>
          text(candidate?.status).toUpperCase() === 'CONSIDERED',
        );
        const alternativeExcludedCandidates = alternativeCandidates.filter(candidate =>
          text(candidate?.status).toUpperCase() === 'EXCLUDED',
        );
        const linearTrace = isLinearDecisionTrace(trace);
        const comparisonRows = selectPublicAlternativeRows(
          selectedCandidate,
          alternativeConsideredCandidates,
          alternativeExcludedCandidates,
        )
          .map(candidate => ({
            candidate,
            comparison: compareDecisionCandidates(
              selectedCandidate || {},
              candidate,
              includeValueTradeoffs,
              { allowFutureCategory: !linearTrace },
            ),
          }));
        const alternatives = comparisonRows.map(({ candidate, comparison }) => ({
          name: concealFeintName(text(candidate?.name), { actorId }),
          targetNames: unique(candidate?.targetNames || []).map(text).filter(Boolean),
          status: text(candidate?.status),
          reason: text(comparison.reason),
          ...(visibilityMode === 'DEVELOPER'
            ? { reasonCode: text(candidate?.reasonCode) }
            : {}),
        }));
        const firstComparison = text(comparisonRows[0]?.comparison?.reason);
        const selectedCandidateId = text(selectedCandidate?.candidateId);
        const otherConsideredCandidates = consideredCandidates.filter(candidate =>
          text(candidate?.candidateId) !== selectedCandidateId,
        );
        const comparisonSubject = hideEnemyPrivateCandidates
          ? `${otherConsideredCandidates.length}项行动`
          : `${otherConsideredCandidates.length}项可用行动`;
        const noMajorAlternativeSummary = otherConsideredCandidates.length
          ? stableVariant(
              [node?.chainId, actorId, selectedCandidateId, comparisonSubject].map(text).join('|'),
              [
                `当时还有${comparisonSubject}可选，但公开的目标、风险和资源条件没有显示哪一项更适合改选。`,
                `除这一步外，当时还考虑过${comparisonSubject}；公开信息不足以支持改选其中某一项。`,
                `其余${comparisonSubject}也在可选范围内，但没有哪一项在公开条件下形成明显优势。`,
                `当时也看过另外${comparisonSubject}，但从公开信息看，没有哪一项明显更值得改选。`,
              ],
            )
          : hideEnemyPrivateCandidates
            ? '公开记录未提供可比较的其他行动，无法确认当时是否还有可用替代方案。'
            : '未记录可比较的其他行动，无法确认当时是否还有可用替代方案。';
        const alternativeSummary = [
          'PLAYER_LOCKED',
          'FORCED',
          'LOST_OPPORTUNITY',
          'DECLINED',
        ].includes(decisionKind) || comparisonRows.length
          ? ''
          : noMajorAlternativeSummary;
        let selectionReason;
        if (decisionKind === 'PLAYER_LOCKED') {
          selectionReason = `玩家锁定了${selectedName}；系统只检查动作是否合法，没有改动玩家的选择`;
        } else if (decisionKind === 'FORCED') {
          selectionReason = `${selectedName}由当前强制行动约束决定`;
        } else if (decisionKind === 'LOST_OPPORTUNITY') {
          selectionReason = text(row?.lostOpportunityReason || '这次行动机会已经失去');
        } else if (decisionKind === 'DECLINED') {
          selectionReason = `放弃本次回应机会；${firstComparison || '没有可兑现的回应收益'}`;
        } else if (trace?.wasOptimal === false) {
          selectionReason = `当前仍有多个可行方案，选择了${selectedName}；${firstComparison || alternativeSummary || '公开信息下无法进一步区分这些方案的取舍'}`;
        } else if (trace?.selectedTiedAtTop === true && number(trace?.topRankedTieCount, 0) > 1) {
          selectionReason = `当时有${number(trace.topRankedTieCount, 0)}项行动在公开比较中没有拉开差距，最终选择${selectedName}；${firstComparison || alternativeSummary || '这些行动的目标推进、风险和资源取舍相同'}`;
        } else if (firstComparison) {
          selectionReason = stableVariant(
            [node?.chainId, actorId, selectedCandidateId, firstComparison].map(text).join('|'),
            [
              `选择${selectedName}；相较主要替代项，${firstComparison}`,
              `选择${selectedName}；与主要替代项相比，${firstComparison}`,
              `选择${selectedName}；两者的主要区别是：${firstComparison}`,
              `选择${selectedName}；主要比较结果是：${firstComparison}`,
            ],
          );
        } else {
          selectionReason = `选择${selectedName}；${alternativeSummary}`;
        }
        const explanationId = `decision-explanation:${++explanationIndex}:${text(node?.chainId) || 'unknown'}`;
        const publicEvidenceAvailable = decisionKind !== 'LOST_OPPORTUNITY' &&
          !!selectedCandidate &&
          !hideEnemyPrivateCandidates &&
          selectedCandidate.publicProjectionAvailable === true;
        const predictedNumbers = decisionProjectionNumbers(
          explanationId,
          selectedCandidate,
          comparisonRows,
          visibilityMode,
          publicEvidenceAvailable,
        );
        const publicNarrowing = (Array.isArray(trace?.narrowing) ? trace.narrowing : [])
          .filter(() => !hideEnemyPrivateCandidates)
          .map(stage => publicDecisionStage(stage, visibilityMode));
        const baseExplanation = {
          schemaVersion: 'DecisionTimeExplanationV1',
          explanationId,
          chainId: text(node?.chainId),
          round: Math.max(0, number(node?.round, 0)),
          actorId,
          actorName: text(row?.actorName || node?.actorName),
          decisionKind,
          visibleContext: {
            candidateCount: hideEnemyPrivateCandidates
              ? candidates.length
              : Math.max(0, number(trace?.candidateCount, candidates.length)),
            narrowing: publicNarrowing,
          },
          selected: {
            name: concealFeintName(selectedName, { actorId }),
            targetNames: decisionKind === 'LOST_OPPORTUNITY'
              ? []
              : unique(
                  selectedCandidate?.targetNames ||
                  node?.targetNames ||
                  node?.targetIds ||
                  [],
                ).map(text).filter(Boolean),
            status: decisionKind === 'LOST_OPPORTUNITY'
              ? 'LOST_OPPORTUNITY'
              : 'SELECTED',
          },
          alternatives,
          objectiveTradeoffs: unique(comparisonRows
            .filter(row => row.comparison.categories.includes('objective'))
            .map(row => row.comparison.reason)),
          riskTradeoffs: unique(comparisonRows
            .filter(row => row.comparison.categories.includes('risk'))
            .map(row => row.comparison.reason)),
          resourceTradeoffs: unique(comparisonRows
            .filter(row => row.comparison.categories.includes('resource'))
            .map(row => row.comparison.reason)),
          futurePoolTradeoffs: linearTrace
            ? []
            : unique(comparisonRows
                .filter(row => row.comparison.categories.includes('future'))
                .map(row => row.comparison.reason)),
          comparisonEvidence: {
            comparisonId: `decision-comparison:${explanationIndex}`,
            changedComponents: alternatives.map(candidate => ({
              alternativeAction: candidate.name,
              reason: candidate.reason,
            })),
            explanation: selectionReason,
            alternativeSummary,
          },
          predicted: {
            publicEvidenceAvailable,
            numbers: predictedNumbers,
          },
          actual: {
            numericTokens: actualNumericTokens,
            factIds: ownedSteps.map(step => text(step?.factId)).filter(Boolean),
            settlementTexts: ownedSteps
              .map(step => text(step?.playerText || step?.text))
              .filter(Boolean),
          },
          ...(visibilityMode === 'DEVELOPER'
            ? {
                selectionLabel: text(trace?.selectionLabel),
                candidateIds: candidates
                  .map(candidate => text(candidate?.candidateId))
                  .filter(Boolean),
                causalValueFacts: [],
              }
            : {}),
        };
        const linearDecomposition = trace?.linearDecomposition;
        const chineseReason = root.__LWCS_BEHAVIOR_DECISION_PIPELINE__?.chineseReason;
        if (
          decisionKind === 'CHOICE' &&
          linearDecomposition &&
          chineseReason &&
          typeof chineseReason.buildPlayerReasons === 'function' &&
          typeof chineseReason.mapToReport === 'function'
        ) {
          const enriched = enrichLinearExplanation(
            baseExplanation,
            linearDecomposition,
            chineseReason,
            hideEnemyPrivateCandidates,
            visibilityMode,
          );
          if (enriched) {
            return enrichPublicTargetSelectionReason(enriched, linearDecomposition, baseExplanation);
          }
        }
        return enrichPublicTargetSelectionReason(baseExplanation, linearDecomposition, baseExplanation);
      });
    });
  }

  /* 轻量线性决策的同源中文理由重投影：把 DecisionContributionTraceV1
     文档经 BehaviorChineseReason_Module 映射进既有 DecisionTimeExplanationV1
     字段（comparisonEvidence/objectiveTradeoffs/riskTradeoffs/resourceTradeoffs/
     alternatives/narrowing/predicted.numbers），futurePoolTradeoffs 恒空。
     predicted.numbers 沿用现有决策预测数字合同形状（DECISION_TIME_PUBLIC_PROJECTION、
     ADD、sourceEventId=explanationId、operands>=2），数字来自公开特征原值；
     审计不过或理由不可用则整体 fail-closed 回退到基础说明。 */
  function enrichPublicTargetSelectionReason(explanation = {}, decomposition = {}, base = {}) {
    const baseReason = text(base?.comparisonEvidence?.explanation);
    if (!baseReason.includes('目标选择不同')) return explanation;
    const publicReasons = (Array.isArray(decomposition?.selection?.deltas)
      ? decomposition.selection.deltas
      : [])
      .filter(delta =>
        delta?.zeroByMask !== true &&
        text(delta?.statusOfSelected) === 'KNOWN' &&
        text(delta?.statusOfAlternative) === 'KNOWN' &&
        number(delta?.deltaContribution, 0) > 1e-12
      )
      .sort((left, right) =>
        Math.abs(number(right?.deltaContribution, 0)) - Math.abs(number(left?.deltaContribution, 0))
      )
      .map(delta => ({
        PUBLIC_HP_RATIO: '所选目标的当前血线更适合优先推进',
        SUCCESS_PROBABILITY: '对所选目标的命中把握更高',
      })[text(delta?.featureCode)])
      .filter(Boolean);
    const reasons = unique(publicReasons).slice(0, 2);
    if (!reasons.length) return explanation;
    return {
      ...explanation,
      comparisonEvidence: {
        ...(explanation?.comparisonEvidence || {}),
        explanation: `选择${text(base?.selected?.name || explanation?.selected?.name)}；${reasons.join('；')}`,
      },
    };
  }

  function enrichLinearExplanation(
    base = {},
    decomposition = {},
    reasonApi = {},
    hideEnemyPrivateCandidates = false,
    visibilityMode = 'PLAYER',
  ) {
    if (hideEnemyPrivateCandidates || !decomposition || typeof decomposition !== 'object') {
      return null;
    }
    const selectedName = text(base?.selected?.name);
    const alternativeName = text(base?.alternatives?.[0]?.name || '');
    const candidateCount = number(base?.visibleContext?.candidateCount, 0);
    let player;
    let report;
    try {
      player = reasonApi.buildPlayerReasons(decomposition, {
        selectedName,
        alternativeName,
        candidateCount,
        decisionKey: text(base?.explanationId || base?.chainId),
      });
      if (!player || !Array.isArray(player.sentences) || player.sentences.length === 0) {
        return null;
      }
      const audit = reasonApi.auditReason(decomposition, player, {});
      if (!audit || audit.ok !== true) return null;
      report = reasonApi.mapToReport(decomposition, player, {
        selectedName,
        alternativeName,
        candidateCount,
        decisionKey: text(base?.explanationId || base?.chainId),
      });
    } catch (error) {
      return null;
    }
    const explanationId = text(base?.explanationId);
    const numbers = (Array.isArray(report?.predictedNumbers) ? report.predictedNumbers : [])
      .filter(token => typeof token?.value === 'number' && Number.isFinite(token.value))
      .slice(0, 12)
      .map((token, index) => {
        const unit = text(token?.unit);
        const value = number(token?.value, 0);
        const consequence = text(token?.tacticalConsequence) ||
          '用于说明这一手在决策时公开特征上的取值';
        return {
          tokenId: `${explanationId}:prediction:linear:${index + 1}`,
          displayName: text(token?.displayName || token?.label),
          label: text(token?.displayName || token?.label),
          value,
          unit,
          subject: consequence,
          sourceName: '决策时公开特征',
          sourceType: 'DECISION_TIME_PUBLIC_PROJECTION',
          operation: 'ADD',
          sourceEventId: explanationId,
          sourceFactId: `${explanationId}:prediction:linear:${index + 1}`,
          visibility: visibilityMode,
          operands: [
            { name: '公开特征值', value, unit },
            { name: '未附加修正', value: 0, unit },
          ],
          derivationRule: text(token?.derivationRule) || '读取决策时公开特征原值',
          tacticalConsequence: consequence,
        };
      });
    const narrowing = (Array.isArray(report?.narrowing) && report.narrowing.length
      ? report.narrowing
      : base?.visibleContext?.narrowing || [])
      .map(stage => publicDecisionStage(stage, visibilityMode));
    const mappedSelectionReason = text(report?.selectionReason);
    const weakMappedSelectionReason = /(?:综合现有公开信息，这一手更合适|相比另一手，当前公开比较更支持这一手|两者相比，这一步的整体取舍更占优|这一手在当前公开比较中更占优)[。！]?$/.test(
      mappedSelectionReason,
    );
    return {
      ...base,
      objectiveTradeoffs: (Array.isArray(report?.objectiveTradeoffs)
        ? report.objectiveTradeoffs
        : []).map(text).filter(Boolean),
      riskTradeoffs: (Array.isArray(report?.riskTradeoffs)
        ? report.riskTradeoffs
        : []).map(text).filter(Boolean),
      resourceTradeoffs: (Array.isArray(report?.resourceTradeoffs)
        ? report.resourceTradeoffs
        : []).map(text).filter(Boolean),
      futurePoolTradeoffs: [],
      alternatives: (Array.isArray(report?.alternatives) ? report.alternatives : [])
        .map(alternative => ({
          name: text(alternative?.name),
          targetNames: [],
          status: text(alternative?.status) || 'CONSIDERED',
          reason: text(alternative?.reason),
        })),
      visibleContext: {
        ...(base?.visibleContext || {}),
        narrowing,
      },
      comparisonEvidence: {
        ...(base?.comparisonEvidence || {}),
        explanation: weakMappedSelectionReason
          ? text(base?.comparisonEvidence?.explanation)
          : mappedSelectionReason || base?.comparisonEvidence?.explanation || '',
        alternativeSummary: text(report?.comparisonEvidence?.alternativeSummary),
      },
      predicted: {
        publicEvidenceAvailable: numbers.length > 0,
        numbers,
      },
    };
  }

  function publicFactReference(value = '', prefix = '事实') {
    const raw = text(value);
    if (!raw) return '';
    const digest = text(runtime.hashBattleValue(raw))
      .replace(/[^0-9a-z]/gi, '')
      .slice(-8);
    return `${prefix}-${digest || '已记录'}`;
  }

  function publicNumericToken(token = {}) {
    return {
      displayName: text(token?.displayName || token?.label),
      label: text(token?.label || token?.displayName),
      value: typeof token?.value === 'number' && Number.isFinite(token.value) ? token.value : null,
      unit: text(token?.unit),
      sourceName: text(token?.sourceName || '战斗事实'),
      sourceType: text(token?.sourceType || 'SETTLEMENT'),
      operation: text(token?.operation || 'SET'),
      sourceEventId: publicFactReference(token?.sourceEventId, '事件'),
      sourceFactId: publicFactReference(token?.sourceFactId, '事实'),
      operands: (Array.isArray(token?.operands) ? token.operands : [])
        .filter(operand => typeof operand?.value === 'number' && Number.isFinite(operand.value))
        .map(operand => ({
          name: text(operand?.name || '来源事实记录值'),
          value: number(operand?.value, 0),
          unit: text(operand?.unit || token?.unit),
        })),
      derivationRule: text(token?.derivationRule || '按来源事实记录值说明实际结算'),
      tacticalConsequence: text(token?.tacticalConsequence || '用于说明这次事实对战斗的实际影响'),
    };
  }

  function publicDecisionTrace(trace = {}) {
    if (!trace || typeof trace !== 'object') return null;
    return {
      candidateCount: Math.max(0, number(trace?.candidateCount, 0)),
      candidates: (Array.isArray(trace?.candidates) ? trace.candidates : []).map(candidate => ({
        name: text(candidate?.name),
        targetNames: unique(candidate?.targetNames || []).map(text).filter(Boolean),
        status: text(candidate?.status),
        reason: text(candidate?.reason || candidate?.reasonPlayerText || candidate?.reasonText),
      })),
      narrowing: (Array.isArray(trace?.narrowing) ? trace.narrowing : []).map(stage => publicDecisionStage(stage)),
      reasonRecord: trace?.reasonRecord && typeof trace.reasonRecord === 'object'
        ? { intent: text(trace.reasonRecord.intent), win: trace.reasonRecord.win ?? null, ...(text(trace.reasonRecord.winTier) ? { winTier: text(trace.reasonRecord.winTier) } : {}),
          aiLine: formatTextNumbers(text(trace.reasonRecord.aiLine)), derivation: (trace.reasonRecord.derivation || []).map(line => formatTextNumbers(text(line))),
          factRefs: (Array.isArray(trace.reasonRecord.factRefs) ? trace.reasonRecord.factRefs : []).map(text).filter(Boolean) }
        : null,
    };
  }

  function publicReconciliation(row = {}) {
    return {
      kind: text(row?.kind),
      status: text(row?.status),
      targetName: text(row?.targetName),
      expected: {
        stateName: text(row?.expected?.stateName),
      },
    };
  }

  function publicSettlementStep(step = {}) {
    return {
      stepRole: text(step?.stepRole),
      actorName: text(step?.actorName),
      targetName: text(step?.targetName),
      byResponder: step?.byResponder === true,
      text: text(step?.text),
      playerText: text(step?.playerText || step?.text),
      numericTokens: (Array.isArray(step?.numericTokens) ? step.numericTokens : [])
        .map(publicNumericToken),
    };
  }

  function publicNarrativeNode(node = {}, mechanicFactIds = new Set()) {
    const decisions = (Array.isArray(node?.decisions) ? node.decisions : []).map(row => ({
      actorName: text(row?.actorName),
      isPrimary: row?.isPrimary === true,
      kind: text(row?.kind),
      trace: publicDecisionTrace(row?.trace),
      lostOpportunityReason: text(row?.lostOpportunityReason),
    }));
    return {
      round: Math.max(0, number(node?.round, 0)),
      actorName: text(node?.actorName),
      action: {
        name: text(node?.action?.name || '行动'),
      },
      targetNames: unique(node?.targetNames || []).map(text).filter(Boolean),
      context: {
        pendingCharges: (Array.isArray(node?.context?.pendingCharges) ? node.context.pendingCharges : [])
          .map(charge => ({
            actorName: text(charge?.actorName),
            actionName: text(charge?.actionName),
            imminent: charge?.imminent === true,
          })),
      },
      decisionKind: text(node?.decisionKind),
      decision: publicDecisionTrace(node?.decision),
      decisions,
      lostOpportunityReason: text(node?.lostOpportunityReason),
      mechanicFactIds: (Array.isArray(node?.factIds) ? node.factIds : []).map(text).filter(id => mechanicFactIds.has(id)),
      settlement: {
        declarationSummary: text(node?.settlement?.declarationSummary),
        steps: (Array.isArray(node?.settlement?.steps) ? node.settlement.steps : [])
          .map(publicSettlementStep),
      },
      reconciliation: (Array.isArray(node?.reconciliation) ? node.reconciliation : [])
        .map(publicReconciliation),
      raceReconciliation: (Array.isArray(node?.raceReconciliation) ? node.raceReconciliation : []).map(row => ({
        kind: text(row?.kind), targetId: text(row?.targetId), targetName: text(row?.targetName), status: text(row?.status),
        expected: cloneValue(row?.expected || {}), actual: row?.actual ? cloneValue(row.actual) : null,
        ...(row?.opportunityId ? { opportunityId: text(row.opportunityId) } : {}), ...(Array.isArray(row?.factIds) && row.factIds.length ? { factIds: row.factIds.map(text) } : {}) })),
      reconciliationSummary: {
        total: Math.max(0, number(node?.reconciliationSummary?.total, 0)),
        confirmed: Math.max(0, number(node?.reconciliationSummary?.confirmed, 0)),
        missed: Math.max(0, number(node?.reconciliationSummary?.missed, 0)),
        preempted: Math.max(0, number(node?.reconciliationSummary?.preempted, 0)),
        unconfirmed: Math.max(0, number(node?.reconciliationSummary?.unconfirmed, 0)),
        magnitudeUnexplained: Math.max(0, number(node?.reconciliationSummary?.magnitudeUnexplained, 0)),
        predictionExceedsTargetHp: Math.max(0, number(node?.reconciliationSummary?.predictionExceedsTargetHp, 0)),
        rawDamageModelDiverged: Math.max(0, number(node?.reconciliationSummary?.rawDamageModelDiverged, 0)),
      },
      isLostOpportunity: text(node?.decisionKind) === 'LOST_OPPORTUNITY',
    };
  }

  function publicExchange(exchange = {}) {
    return {
      round: Math.max(0, number(exchange?.round, 0)),
      actorName: text(exchange?.actorName),
      targetGroups: (Array.isArray(exchange?.targetGroups) ? exchange.targetGroups : []).map(group => ({
        targetName: text(group?.targetName),
        text: text(group?.text),
        responseSummary: text(group?.responseSummary),
        resultSummary: text(group?.resultSummary),
        continuationSummary: text(group?.continuationSummary),
      })),
      text: text(exchange?.text),
      responseSummary: text(exchange?.responseSummary),
      resultSummary: text(exchange?.resultSummary),
      continuationSummary: text(exchange?.continuationSummary),
    };
  }

  function publicRoundSummary(row = {}) {
    return {
      round: Math.max(0, number(row?.round, 0)),
      headline: text(row?.headline),
      summary: text(row?.summary),
      passiveSummary: text(row?.passiveSummary),
    };
  }

  function publicTerminalResult(terminal = {}) {
    return {
      terminal: terminal?.terminal === true,
      winner: text(terminal?.winner || 'unfinished'),
      status: text(terminal?.status),
      terminalReason: text(terminal?.terminalReason || terminalText(terminal)),
      timeLimitReached: terminal?.timeLimitReached === true,
    };
  }

  function publicPreviewStopReason(reason = {}, params = null) {
    const code = text(reason?.code);
    const wanted = previewStopReasonParams[code] || [];
    const given = params && typeof params === 'object' ? params : reason?.params && typeof reason.params === 'object' ? reason.params : {};
    const ownParams = Object.fromEntries(wanted.map(key => [key, text(given?.[key])]));
    const playerText = previewStopReasonText[code] ? renderStopReasonText(code, ownParams) : '本次战斗推进已经停止。';
    return { code, text: playerText, ...(wanted.length ? { params: ownParams } : {}) };
  }
  // TRUCE_PENDING 的提议者：本次结算里「待回应」那条罢手事实写的提议者（没有就写「对方」）。
  function stopReasonParams(code = '', factRegistry = []) {
    if (code !== 'TRUCE_PENDING') return null;
    const pending = [...factRegistry].reverse().find(fact => text(fact?.mechanic?.kind) === 'TRUCE' && text(fact?.mechanic?.phase) === 'pending');
    const proposer = text(pending?.mechanic?.values?.proposer);
    return { proposer: validStopReasonParam(proposer) ? proposer : '对方' };
  }

  function publicFinalSummary(summary = {}) {
    const result = cloneValue(summary || {});
    delete result.canonicalFactIds;
    delete result.pipelineStats;
    delete result.terminalInterruptions;
    if (result.terminalResult) result.terminalResult = publicTerminalResult(result.terminalResult);
    return result;
  }

  // aiNextIntents：给 AI 的下一意图（含敌方打算）；没有就用 summary 里的（玩家口径）。
  function publicAiSummary(summary = {}, roundOverview = [], recentReasons = [], truceResponse = '', mechanicFacts = null, aiNextIntents = null) {
    const compactUnit = unit => ({
      name: text(unit?.name),
      hp: number(unit?.hp, 0),
      hpMax: number(unit?.hpMax, 0),
      shield: number(unit?.shield, 0),
      resourceVisibility: text(unit?.resourceVisibility || 'PUBLIC'),
      resources: text(unit?.resourceVisibility).toUpperCase() === 'HIDDEN'
        ? null
        : cloneValue(unit?.resources || {}),
      states: (Array.isArray(unit?.states) ? unit.states : []).map(state => ({
        name: text(typeof state === 'string' ? state : state?.name),
        duration: Math.max(0, number(typeof state === 'string' ? 0 : state?.duration, 0)),
      })).filter(state => state.name),
      actionState: text(unit?.actionState),
    });
    return {
      schemaVersion: 'AIPlayerSummaryV1',
      headline: text(summary?.headline || summary?.outcomeSummary),
      outcomeSummary: text(summary?.outcomeSummary || summary?.text),
      actualRoundCount: Math.max(0, number(summary?.roundCount, 0)),
      sides: {
        player: (summary?.sides?.player?.units || []).map(compactUnit),
        enemy: (summary?.sides?.enemy?.units || []).map(compactUnit),
      },
      advantage: text(summary?.advantage),
      trend: text(summary?.trend),
      risks: [...(summary?.risks || [])].map(text).filter(Boolean),
      tacticalWindows: [...(summary?.tacticalWindows || [])].map(text).filter(Boolean),
      nextIntents: {
        player: text(aiNextIntents?.player || summary?.nextIntents?.player),
        enemy: text(aiNextIntents?.enemy || summary?.nextIntents?.enemy),
      },
      recentRoundSummaries: (Array.isArray(roundOverview) ? roundOverview : [])
        .slice(-3)
        .map(row => ({
          round: Math.max(0, number(row?.round, 0)),
          summary: text(row?.summary),
        })),
      recentReasons: (Array.isArray(recentReasons) ? recentReasons : []).map(row => ({
        round: Math.max(0, number(row?.round, 0)), actor: text(row?.actor), line: text(row?.line),
        ...(Array.isArray(row?.basis) && row.basis.length ? { basis: row.basis.map(text).filter(Boolean) } : {}),
      })),
      ...(text(truceResponse) ? { truceResponse: text(truceResponse) } : {}),
      ...(mechanicFacts && typeof mechanicFacts === 'object' && Object.keys(mechanicFacts).length
        ? { mechanicFacts: Object.fromEntries(['terms', 'progress', 'truce', 'position'].filter(key => text(mechanicFacts[key])).map(key => [key, text(mechanicFacts[key])])) } : {}),
    };
  }

  /* 叙述版战斗摘要（用户 11-18 提示词第 7～10 条）：写正文的 AI 读的 <battle_summary>。从源头拆开——角色的自估局面（档位、
     百分比）与估值推导（胜过次优手多少、主要在哪项）只是决策内部的数，不进叙述（用户：「为什么不一开始就不交给AI这些会污染AI
     的内容」）；胜负、剩余由战斗引擎写进变量，推进那一步读卷宗与变量。字段名用中文，另带「说明」；约束写正向，不举反例（粉红大象）。
     敌方的意图与依据照给（作者视角，11-18 拍板）。 */
  const NARRATIVE_SUMMARY_NOTES = Object.freeze([
    '场上事实是已经成立的事，可以直接写进叙述。',
    '各手打算是每个角色出每一手时的意图和他看到的依据，用来写角色的心理活动和临场判断。',
    '对手的打算通过对手自己的言行、神情、气势表现出来；战斗结束后的复盘里可以直接点明。',
    '站位是双方的远近：在后的人要被近身攻击，对方得先冲过来。',
  ]);
  // 去掉一行打算里的估值部分：「X选【招】，意图：…；自估局面：…；胜过【…】…」→「X选【招】，意图：…」。
  const narrativeLine = line => text(line).split('；')[0].replace(/（?自估(?:局面|胜算)[：:][^）；]*）?/g, '').trim();
  const narrativeIntent = line => text(line).replace(/（自估(?:局面|胜算)[：:][^）]*）/g, '').replace(/；?自估(?:局面|胜算)[：:][^；]*/g, '').trim();
  const NARRATIVE_RESOURCE_NAMES = Object.freeze([['soul', '魂力'], ['spirit', '精神力'], ['stamina', '体力']]);
  const narrativeResources = (resources = null) => {
    if (!resources || typeof resources !== 'object') return null;
    const pairs = NARRATIVE_RESOURCE_NAMES.filter(([key]) => Number.isFinite(Number(resources[key])))
      .map(([key, name]) => [name, `${Math.round(Number(resources[key]))}/${Math.round(Number(resources[`${key}Max`] ?? resources[key]))}`]);
    return pairs.length ? Object.fromEntries(pairs) : null;
  };
  function narrativeSummaryForAI(summary = {}) {
    const unit = row => ({
      名字: text(row?.name), 生命: number(row?.hp, 0), 生命上限: number(row?.hpMax, 0),
      ...(number(row?.shield, 0) > 0 ? { 护盾: number(row?.shield, 0) } : {}),
      ...(narrativeResources(row?.resources) ? { 资源: narrativeResources(row.resources) } : {}),
      ...((row?.states || []).length ? { 状态: row.states.map(state => (state.duration > 0 ? `${state.name}（剩${state.duration}回合）` : state.name)) } : {}),
      ...(text(row?.actionState) ? { 行动状态: text(row.actionState) } : {}),
    });
    const facts = summary?.mechanicFacts || {};
    const sceneFacts = Object.fromEntries([['交手约定', facts.terms], ['赌约进度', facts.progress], ['罢手', facts.truce], ['站位', facts.position]]
      .filter(([, value]) => text(value)).map(([key, value]) => [key, text(value)]));
    // 依据里已经写在场上事实里的那一句不重复（拒绝罢手之后每一手都会带着它）。
    const factLines = new Set(Object.values(sceneFacts));
    const basisOf = row => (row?.basis || []).map(text).filter(line => line && !factLines.has(line));
    const intents = Object.fromEntries([['我方', summary?.nextIntents?.player], ['敌方', summary?.nextIntents?.enemy]]
      .map(([key, value]) => [key, narrativeIntent(value)]).filter(([, value]) => value));
    return {
      说明: [...NARRATIVE_SUMMARY_NOTES],
      战果: text(summary?.headline),
      回合数: Math.max(0, number(summary?.actualRoundCount, 0)),
      双方: { 我方: (summary?.sides?.player || []).map(unit), 敌方: (summary?.sides?.enemy || []).map(unit) },
      // 局势只留结论那一句（前面是存活人数、平均生命比例这些统计，双方栏里已经有）。
      ...(text(summary?.advantage) ? { 局势: text(summary.advantage).split('；').pop().trim() } : {}),
      ...(text(summary?.trend) ? { 走势: text(summary.trend) } : {}),
      ...((summary?.risks || []).length ? { 隐患: [...summary.risks].map(text).filter(Boolean) } : {}),
      ...((summary?.tacticalWindows || []).length ? { 战机: [...summary.tacticalWindows].map(text).filter(Boolean) } : {}),
      ...(Object.keys(sceneFacts).length ? { 场上事实: sceneFacts } : {}),
      ...(text(summary?.truceResponse) && !sceneFacts.罢手 ? { 罢手回应: text(summary.truceResponse) } : {}),
      近几回合: (summary?.recentRoundSummaries || []).map(row => ({ 回合: number(row?.round, 0), 经过: text(row?.summary) })).filter(row => row.经过),
      各手打算: (summary?.recentReasons || []).map(row => ({ 回合: number(row?.round, 0), 打算: narrativeLine(row?.line),
        ...(basisOf(row).length ? { 依据: basisOf(row) } : {}) })).filter(row => row.打算),
      ...(Object.keys(intents).length ? { 接下来的打算: intents } : {}),
    };
  }
  const narrativeSummaryText = summary => JSON.stringify(narrativeSummaryForAI(summary));

  function publicDecisionExplanation(explanation = {}, index = 0) {
    return {
      decisionId: `决策-${index + 1}`,
      round: Math.max(0, number(explanation?.round, 0)),
      actorName: text(explanation?.actorName),
      decisionKind: text(explanation?.decisionKind),
      visibleContext: {
        candidateCount: Math.max(0, number(explanation?.visibleContext?.candidateCount, 0)),
        narrowing: cloneValue(explanation?.visibleContext?.narrowing || []),
      },
      selected: cloneValue(explanation?.selected || {}),
      alternatives: (Array.isArray(explanation?.alternatives) ? explanation.alternatives : []).map(alternative => ({
        name: text(alternative?.name),
        targetNames: unique(alternative?.targetNames || []).map(text).filter(Boolean),
        status: text(alternative?.status),
        reason: text(alternative?.reason),
      })),
      objectiveTradeoffs: [...(explanation?.objectiveTradeoffs || [])].map(text).filter(Boolean),
      riskTradeoffs: [...(explanation?.riskTradeoffs || [])].map(text).filter(Boolean),
      resourceTradeoffs: [...(explanation?.resourceTradeoffs || [])].map(text).filter(Boolean),
      futurePoolTradeoffs: [...(explanation?.futurePoolTradeoffs || [])].map(text).filter(Boolean),
      comparisonEvidence: {
        explanation: text(explanation?.comparisonEvidence?.explanation),
        alternativeSummary: text(explanation?.comparisonEvidence?.alternativeSummary),
      },
      predicted: {
        publicEvidenceAvailable: explanation?.predicted?.publicEvidenceAvailable === true,
        numbers: (Array.isArray(explanation?.predicted?.numbers) ? explanation.predicted.numbers : [])
          .map(publicNumericToken),
      },
      actual: {
        numericTokens: (Array.isArray(explanation?.actual?.numericTokens) ? explanation.actual.numericTokens : [])
          .map(publicNumericToken),
        settlementTexts: (Array.isArray(explanation?.actual?.settlementTexts) ? explanation.actual.settlementTexts : [])
          .map(text)
          .filter(Boolean),
      },
    };
  }

  function buildPublicReportDto(report = {}) {
    const roundOverview = (Array.isArray(report?.roundOverview) ? report.roundOverview : [])
      .map(publicRoundSummary);
    const finalSummary = publicFinalSummary(report?.finalSummary || {});
    const exchanges = (Array.isArray(report?.exchanges) ? report.exchanges : []).map(publicExchange);
    // 每张行动卡挂着哪些机制事实（T26 第 4 批）：界面据此把对轰、破防的演算放进这张卡的判定依据。只给机制事实的 id，其余事实 id 不进公开 DTO。
    const mechanicFactIds = new Set((Array.isArray(report?.mechanicFacts) ? report.mechanicFacts : []).map(fact => text(fact?.factId)).filter(Boolean));
    return {
      schemaVersion: reportSchemaVersion,
      battleId: text(report?.battleId || report?.sourceDraftHash),
      draftHash: text(report?.sourceDraftHash),
      sourceDraftHash: text(report?.sourceDraftHash),
      visibilityMode: text(report?.visibilityMode),
      projectionStatus: text(report?.projectionStatus),
      actualRoundCount: Math.max(0, number(report?.actualRoundCount, 0)),
      previewStopReason: publicPreviewStopReason(report?.previewStopReason || {}),
      terminalResult: publicTerminalResult(report?.terminalResult || {}),
      objectiveSummary: {
        headline: text(finalSummary?.headline),
        outcomeSummary: text(finalSummary?.outcomeSummary || finalSummary?.text),
        advantage: text(finalSummary?.advantage),
        trend: text(finalSummary?.trend),
      },
      roundSummaries: roundOverview,
      roundOverview,
      decisionExplanations: (Array.isArray(report?.decisionExplanations) ? report.decisionExplanations : [])
        .map((explanation, index) => publicDecisionExplanation(explanation, index)),
      realizedOutcomes: exchanges,
      resourceTimeline: roundOverview.map(row => ({
        round: row.round,
        summary: row.summary,
      })),
      finalResult: finalSummary,
      finalSummary,
      exchanges,
      narrativeChain: (Array.isArray(report?.narrativeChain) ? report.narrativeChain : [])
        .map(node => publicNarrativeNode(node, mechanicFactIds)),
      aiStructuredSummary: publicAiSummary(finalSummary, roundOverview, report?.aiStructuredSummary?.recentReasons, report?.aiStructuredSummary?.truceResponse,
        report?.aiStructuredSummary?.mechanicFacts, report?.aiStructuredSummary?.nextIntents),
      battleHeadline: text(report?.battleHeadline),
      // 机制事实（T26 第 2 批）：已按可见性投影。
      mechanicFacts: cloneValue(Array.isArray(report?.mechanicFacts) ? report.mechanicFacts : []),
    };
  }

  function build(input = {}) {
    const sourceDraft = input?.draft && typeof input.draft === 'object' ? input.draft : null;
    if (!sourceDraft || text(sourceDraft?.status) !== 'DRAFT') throw new Error('battle_report_draft_invalid');
    const draftHash = text(sourceDraft?.draftHash);
    if (!draftHash || runtime.verifyBattleDraftAttestation(sourceDraft) !== true) {
      throw new Error('BATTLE_COMMIT_HASH_MISMATCH:draft');
    }
    const draft = sourceDraft;
    const visibilityMode = normalizeVisibilityMode(input?.visibilityMode || 'PLAYER');
    const ledger = Array.isArray(draft?.ledger) ? draft.ledger.filter(Boolean) : [];
    const ledgerOrderByFactId = new Map(
      ledger.map((event, index) => [text(event?.eventId), index]),
    );
    const directory = buildEntityDirectory(draft, ledger);
    const actionReferences = buildActionReferenceMap(ledger);
    // 佯装行动的动作 id（chargeInterruptText 用）：本次构建内有效。
    currentFeintActionIds = new Set(ledger.filter(event => text(event?.actionType).toUpperCase() === 'FEINT' && ['action_start', 'pass'].includes(text(event?.eventKind)))
      .map(event => text(event?.actionId)).filter(Boolean));
    {
      const feintPasses = ledger.filter(event => text(event?.eventKind) === 'pass' && text(event?.actionType).toUpperCase() === 'FEINT');
      const seersOf = event => (Array.isArray(event?.meta?.feint?.seenBy) ? event.meta.feint.seenBy : []).map(text).filter(Boolean);
      currentFeintConceal = {
        active: visibilityMode !== 'DEVELOPER' && REPORT_VISIBILITY.enemyReasoning !== 'FULL' &&
          (REPORT_VISIBILITY.enemyReasoning === 'INTENT_ONLY' || draft?.terminalResult?.terminal !== true),
        seenByAction: new Map(feintPasses.map(event => [text(event?.actionId), seersOf(event)])),
        // 行动者按原始 id 与公开 id 各记一份（因果链、判定依据里用的是公开 id）。
        seenByActor: new Map(feintPasses.flatMap(event => [[text(event?.actorId), seersOf(event)], [text(publicEntityId(directory, event?.actorId)), seersOf(event)]])),
        directory,
      };
    }
    const factRegistry = ledger.map(event => buildFact(event, visibilityMode, directory, actionReferences));
    const factsById = new Map(factRegistry.map(fact => [fact.factId, fact]));
    const sourceEventsByFactId = new Map(ledger.map(event => [text(event?.eventId), event]));
    const actionStarts = new Map(ledger
      .filter(event => ['action_start', 'charge_start'].includes(text(event?.eventKind)))
      .map(event => [text(event?.actionId), event])
      .filter(([actionId]) => !!actionId));
    const exchangeMap = new Map();
    const roundCanonicalFactIds = new Map();
    const finalCanonicalFactIds = [];
    const terminalInterruptions = [];
    ledger.forEach(event => {
      const factId = text(event?.eventId);
      const fact = factsById.get(factId);
      if (!fact) return;
      const round = Math.max(0, number(event?.round, 0));
      const kind = text(event?.eventKind);
      if (kind === 'round_summary') {
        const ownerId = `round:${round}`;
        fact.canonicalFactOwner = ownerId;
        if (!roundCanonicalFactIds.has(round)) roundCanonicalFactIds.set(round, []);
        roundCanonicalFactIds.get(round).push(factId);
        return;
      }
      if (kind === 'battle_objective_resolved') {
        fact.canonicalFactOwner = 'final-summary';
        finalCanonicalFactIds.push(factId);
        return;
      }
      if (isTerminalCancellation(event)) {
        fact.canonicalFactOwner = 'final-summary';
        finalCanonicalFactIds.push(factId);
        terminalInterruptions.push({
          sourceFactId: factId,
          round,
          actorName: fact.actorName,
          actionRole: fact.actionRole,
          summary: fact.summary,
        });
        return;
      }
      if (
        (passiveEventKinds.has(kind) && !isActionScopedOpportunityFact(event)) ||
        text(event?.actionRole) === 'STATE_TICK'
      ) {
        const ownerId = `round:${round}`;
        fact.canonicalFactOwner = ownerId;
        if (!roundCanonicalFactIds.has(round)) roundCanonicalFactIds.set(round, []);
        roundCanonicalFactIds.get(round).push(factId);
        return;
      }
      const eventActionRole = text(event?.actionRole).toUpperCase();
      const rootActionId = eventActionRole === 'ASSIST' && text(event?.actionId)
        ? text(event.actionId)
        : resolveRootActionId(event, actionStarts);
      const publicRootActionId = publicActionReference(rootActionId, actionReferences, visibilityMode);
      const exchangeId = rootActionId
        ? `exchange:${publicRootActionId || `${round}:${exchangeMap.size + 1}`}`
        : `exchange:${kind || 'event'}:${round}:${factId}`;
      if (!exchangeMap.has(exchangeId)) {
        exchangeMap.set(exchangeId, {
          exchangeId,
          round,
          rootActionId: visibilityMode === 'DEVELOPER' ? rootActionId : publicRootActionId,
          actorId: fact.actorId,
          actorName: fact.actorName,
          targetIds: [...fact.targetIds],
          factIds: [],
          action: { name: fact.actionName, role: fact.actionRole },
        });
      }
      exchangeMap.get(exchangeId).factIds.push(factId);
      fact.canonicalFactOwner = exchangeId;
    });
    const exchanges = [...exchangeMap.values()]
      .map(exchange => exchangePresentation(exchange, factsById, directory))
      .sort((left, right) =>
        left.round - right.round ||
        number(ledgerOrderByFactId.get(text(left.factIds[0])), Number.MAX_SAFE_INTEGER) -
          number(ledgerOrderByFactId.get(text(right.factIds[0])), Number.MAX_SAFE_INTEGER)
      );
    const rawRoundOverview = buildRoundOverview(
      draft,
      ledger,
      factsById,
      exchanges,
      directory,
      visibilityMode,
    );
    rawRoundOverview.forEach(row => {
      row.canonicalFactIds = roundCanonicalFactIds.get(row.round) || [];
    });
    const roundOverview = projectRoundOverviewForVisibility(rawRoundOverview, visibilityMode);
    const sourceDecisionCount = Array.isArray(draft?.decisionAudit) ? draft.decisionAudit.length : 0;
    const finalSummary = buildFinalSummary(
      draft,
      roundOverview,
      directory,
      terminalInterruptions,
      visibilityMode,
    );
    finalSummary.canonicalFactIds = finalCanonicalFactIds;
    // 罢手的同意与拒绝（拍板 9）：本次结算里最近的一条回应，一句事实。
    const latestTruceAnswer = [...factRegistry].reverse().find(fact => fact?.mechanic?.kind === 'TRUCE' && ['accepted', 'declined'].includes(text(fact.mechanic.phase)));
    // 决策 → 依据的机制事实（buildNarrativeChain 按落点填），AI 理由行与因果链共用。
    const decisionRefs = new Map();

    /* 因果链主轴：局面 → 决策 → 机制结算 → 对账。
       它复用上面已经算好并会被 auditProjection 校验的 exchange 分组，
       只负责按因果顺序重新串联，并补上原先缺失的局面与对账两块。 */
    const narrativeChain = buildNarrativeChain({
      draft,
      exchanges,
      factsById,
      directory,
      sourceEventsByFactId,
      ledger,
      remainingHpById: buildRemainingHpIndex(draft),
      hpMaxById: buildHpMaxIndex(draft),
      battleOver: draft?.terminalResult?.terminal === true,
      decisionRefs,
    });
    // 给 AI 的下一意图（11-18 用户拍板：AI 能看敌方意图）：同一套写法，读者换成 AI；玩家那份在 finalSummary.nextIntents 里。
    const aiNextIntents = {
      player: latestSideIntent(draft?.decisionAudit || [], finalSummary?.sides?.player?.units || [], directory, finalSummary?.terminalResult || {}, 'player', visibilityMode, 'AI'),
      enemy: latestSideIntent(draft?.decisionAudit || [], finalSummary?.sides?.enemy?.units || [], directory, finalSummary?.terminalResult || {}, 'enemy', visibilityMode, 'AI'),
    };
    const aiSummaryInput = buildAiSummaryInput(finalSummary, roundOverview, recentReasonLines(draft, directory, visibilityMode, decisionRefs, factsById),
      text(latestTruceAnswer?.summary), aiMechanicFacts(factRegistry), aiNextIntents);
    const pipelineStats = buildPipelineStats(narrativeChain);
    const decisionExplanations = buildDecisionTimeExplanations(
      narrativeChain,
      visibilityMode,
      directory,
    );
    const projectedNarrativeChain = projectNarrativeChainForVisibility(
      narrativeChain,
      visibilityMode,
      directory,
      draft?.terminalResult?.terminal === true,
    );
    /* 决策投影完整性不变量：draft 里每一条决策都必须在因果链上找到落点。
       这条检查原先挂在 adjudications 上（DECISION_ADJUDICATION_MISSING），
       它正是发现"一次交锋挂多个决策时反应方被丢弃"那个 bug 的检查，
       撤掉 adjudications 时必须整体搬到 chain，不能顺手丢掉。 */
    const projectedDecisionCount = narrativeChain.reduce(
      (sum, node) => sum + (Array.isArray(node?.decisions) ? node.decisions.length : 0),
      0,
    );
    const projectedTerminal = projectTerminalResult(draft?.terminalResult || {}, visibilityMode, directory);
    const chainRenderInput = {
      chain: narrativeChain,
      terminalResult: projectedTerminal,
      roundCount: Math.max(0, number(draft?.actualRoundCount, 0)),
      sides: {
        player: finalSummary?.sides?.player?.units || [],
        enemy: finalSummary?.sides?.enemy?.units || [],
      },
    };
    const battleHeadline = buildBattleHeadline(chainRenderInput);
    factRegistry.forEach(fact => {
      fact.projectionRefs.push({ ownerId: fact.canonicalFactOwner, projection: 'DETAIL' });
      const roundId = `round:${fact.round}`;
      if (fact.canonicalFactOwner !== roundId) fact.projectionRefs.push({ ownerId: roundId, projection: 'ROUND_REFERENCE' });
      if (fact.canonicalFactOwner !== 'final-summary') fact.projectionRefs.push({ ownerId: 'final-summary', projection: 'SUMMARY_REFERENCE' });
    });
    return {
      schemaVersion: reportSchemaVersion,
      termDictionaryVersion: reportTermDictionaryVersion,
      visibilityMode,
      actualRoundCount: Math.max(0, number(draft?.actualRoundCount, 0)),
      previewStopReason: publicPreviewStopReason(draft?.previewStopReason || {}, stopReasonParams(text(draft?.previewStopReason?.code), factRegistry)),
      terminalResult: projectedTerminal,
      projectionStatus: 'PENDING',
      sourceDecisionCount,
      projectedDecisionCount,
      sourceDraftHash: draftHash,
      sourceLedgerCount: ledger.length,
      factRegistry,
      mechanicFacts: publicMechanicFacts(factRegistry, visibilityMode),
      roundOverview,
      exchanges,
      finalSummary,
      aiStructuredSummary: {
        schemaVersion: 'AIPlayerSummaryV1',
        ...cloneValue(aiSummaryInput),
      },
      decisionExplanations,
      narrativeChain: projectedNarrativeChain,
      pipelineStats,
      battleHeadline,
    };
  }

  function buildProjectionSet(input = {}) {
    const sourceDraft = input?.draft && typeof input.draft === 'object' ? input.draft : null;
    if (!sourceDraft || text(sourceDraft?.status) !== 'DRAFT') throw new Error('battle_report_draft_invalid');
    const draftHash = text(sourceDraft?.draftHash);
    if (!draftHash || runtime.verifyBattleDraftAttestation(sourceDraft) !== true) {
      throw new Error('BATTLE_COMMIT_HASH_MISMATCH:draft');
    }
    const projections = {};
    visibilityModes.forEach(visibilityMode => {
      const reportDto = build({ draft: sourceDraft, visibilityMode });
      const reportAudit = auditProjection(reportDto);
      projections[visibilityMode] = {
        visibilityMode,
        passed: reportAudit?.passed === true,
        fatalCount: Math.max(0, number(reportAudit?.fatalCount, 0)),
        fatals: cloneValue(reportAudit?.fatals || []),
        diagnostics: cloneValue(reportAudit?.diagnostics || {}),
        reportHash: text(reportAudit?.reportHash),
        reportDto: reportAudit?.reportDto || null,
      };
    });
    return {
      schemaVersion: 'BattleReportProjectionSetV1',
      sourceDraftHash: draftHash,
      projectionModes: [...visibilityModes],
      projections,
    };
  }

  function auditProjection(reportDto = {}) {
    const report = reportDto && typeof reportDto === 'object' ? { ...reportDto } : {};
    const fatals = [];
    const pushFatal = (code, detail = {}) => fatals.push({ code, ...detail });
    const publicProjection = report?.visibilityMode !== 'DEVELOPER';
    if (text(report?.schemaVersion) !== reportSchemaVersion) {
      pushFatal('REPORT_SCHEMA_VERSION_INVALID', {
        expected: reportSchemaVersion,
        actual: text(report?.schemaVersion),
      });
    }
    if (!visibilityModes.includes(text(report?.visibilityMode).toUpperCase())) {
      pushFatal('REPORT_VISIBILITY_MODE_INVALID', {
        actual: text(report?.visibilityMode),
      });
    }
    if (text(report?.termDictionaryVersion) !== reportTermDictionaryVersion) {
      pushFatal('REPORT_TERM_DICTIONARY_INVALID', {
        expected: reportTermDictionaryVersion,
        actual: text(report?.termDictionaryVersion),
      });
    }
    const stopReason = report?.previewStopReason;
    if (!stopReason || typeof stopReason !== 'object' || Array.isArray(stopReason)) {
      pushFatal('REPORT_STOP_REASON_INVALID', { reason: 'STOP_REASON_MISSING' });
    } else {
      const stopReasonCode = text(stopReason?.code);
      // 按模板校验（T26 第 3 批，拍板 5）：带参数的码先验参数（齐全、是短名字；罢手提议者要么是本场「待回应」事实里的提议者，要么是「对方」），
      // 再把参数填进模板，和文字逐字比对。
      const wantedParams = previewStopReasonParams[stopReasonCode] || [];
      const stopParams = stopReason?.params && typeof stopReason.params === 'object' ? stopReason.params : {};
      const badParam = wantedParams.find(key => !validStopReasonParam(stopParams[key]));
      if (badParam) {
        pushFatal('REPORT_STOP_REASON_INVALID', { reason: 'STOP_REASON_PARAM_INVALID', stopReasonCode, param: badParam });
      }
      if (stopReasonCode === 'TRUCE_PENDING' && !badParam) {
        const proposers = new Set((Array.isArray(report?.factRegistry) ? report.factRegistry : [])
          .filter(fact => text(fact?.mechanic?.kind) === 'TRUCE' && text(fact?.mechanic?.phase) === 'pending')
          .map(fact => text(fact?.mechanic?.values?.proposer)).filter(Boolean));
        const proposer = text(stopParams.proposer);
        if (!(proposers.has(proposer) || (!proposers.size && proposer === '对方'))) {
          pushFatal('REPORT_STOP_REASON_INVALID', { reason: 'STOP_REASON_PARAM_UNSOURCED', stopReasonCode, param: 'proposer' });
        }
      }
      const expectedStopReasonText = previewStopReasonText[stopReasonCode] ? renderStopReasonText(stopReasonCode, stopParams) : '';
      if (!expectedStopReasonText) {
        pushFatal('REPORT_STOP_REASON_INVALID', {
          reason: 'STOP_REASON_CODE_UNKNOWN',
          stopReasonCode,
        });
      } else if (text(stopReason?.text) !== expectedStopReasonText) {
        pushFatal('REPORT_STOP_REASON_INVALID', {
          reason: 'STOP_REASON_TEXT_MISMATCH',
          stopReasonCode,
          expected: expectedStopReasonText,
          actual: text(stopReason?.text),
        });
      }
      const terminal = report?.terminalResult?.terminal === true;
      if ((stopReasonCode === 'BATTLE_TERMINAL') !== terminal) {
        pushFatal('REPORT_STOP_REASON_INVALID', {
          reason: 'STOP_REASON_TERMINAL_MISMATCH',
          stopReasonCode,
          terminal,
        });
      }
    }
    const projectionDirectory = new Map();
    const registry = Array.isArray(report?.factRegistry) ? report.factRegistry : [];
    const factsById = new Map();
    registry.forEach((fact, index) => {
      const factId = text(fact?.factId);
      if (!factId) {
        pushFatal('REPORT_FACT_MISSING', { index, reason: 'FACT_ID_MISSING' });
        return;
      }
      if (factsById.has(factId)) {
        pushFatal('REPORT_FACT_OWNER_CONFLICT', { factId, reason: 'FACT_REGISTERED_TWICE' });
        return;
      }
      factsById.set(factId, fact);
      (Array.isArray(fact?.numericTokens) ? fact.numericTokens : []).forEach((token, tokenIndex) => {
        if (
          typeof token?.value !== 'number' || !Number.isFinite(token.value) ||
          text(token?.sourceEventId) !== factId ||
          text(token?.sourceFactId) !== factId
        ) {
          pushFatal('REPORT_NUMBER_SOURCE_MISSING', { factId, tokenIndex });
        }
        if (
          publicProjection &&
          (!text(token?.displayName || token?.label) ||
            !text(token?.unit) ||
            !text(token?.derivationRule) ||
            !text(token?.tacticalConsequence) ||
            !Array.isArray(token?.operands) ||
            token.operands.length < 1 ||
            token.operands.some(operand =>
              !text(operand?.name) ||
              !Number.isFinite(Number(operand?.value)) ||
              !text(operand?.unit)
            ))
        ) {
          pushFatal('REPORT_NUMBER_SOURCE_MISSING', {
            factId,
            tokenIndex,
            reason: 'PUBLIC_NUMBER_EXPLANATION_INCOMPLETE',
          });
        }
        const eventKind = text(fact?.eventKind);
        const resourceToken = text(token?.sourceType) === 'RESOURCE';
        const genericResourceLabel = text(token?.label) === '资源变化';
        const expectedResourceLabel = resourceTokenLabelFromParts(token?.unit, token?.operation);
        const numericLabel = text(token?.label);
        const numericOperation = text(token?.operation);
        const expectedDirectOperation = new Map([
          ['成功率', 'SET'],
          ['随机值', 'SET'],
          ['持续时间', 'SET'],
          ['护盾增加', 'ADD'],
          ['剩余护盾', 'SET'],
        ]).get(numericLabel);
        if (
          (resourceToken && eventKind !== 'resource_change') ||
          (resourceToken && text(token?.label) !== expectedResourceLabel) ||
          (genericResourceLabel && (!resourceToken || eventKind !== 'resource_change')) ||
          (numericLabel === '物品数量变化' && eventKind !== 'item_consume') ||
          (expectedDirectOperation && numericOperation !== expectedDirectOperation)
        ) {
          pushFatal('REPORT_NUMBER_SEMANTIC_MISMATCH', {
            factId,
            tokenIndex,
            eventKind,
            label: numericLabel,
            expectedLabel: resourceToken ? expectedResourceLabel : '',
            operation: numericOperation,
            expectedOperation: expectedDirectOperation || '',
          });
        }
      });
      if (publicProjection && fact?.developerDetail !== undefined) {
        pushFatal('REPORT_VISIBILITY_LEAK', { factId, reason: 'DEVELOPER_DETAIL_IN_PLAYER_REPORT' });
      }
    });
    if (number(report?.sourceLedgerCount, registry.length) !== registry.length) {
      pushFatal('REPORT_FACT_MISSING', {
        reason: 'LEDGER_FACT_COUNT_MISMATCH',
        sourceLedgerCount: number(report?.sourceLedgerCount, 0),
        factCount: registry.length,
      });
    }
    if (
      Number.isFinite(Number(report?.sourceDecisionCount)) &&
      Number.isFinite(Number(report?.projectedDecisionCount)) &&
      Number(report.sourceDecisionCount) !== Number(report.projectedDecisionCount)
    ) {
      pushFatal('DECISION_ADJUDICATION_MISSING', {
        sourceDecisionCount: Number(report.sourceDecisionCount),
        projectedDecisionCount: Number(report.projectedDecisionCount),
      });
    }
    const decisionExplanations = Array.isArray(report?.decisionExplanations)
      ? report.decisionExplanations
      : [];
    if (decisionExplanations.length !== Number(report?.projectedDecisionCount || 0)) {
      pushFatal('REPORT_FACT_MISSING', {
        reason: 'DECISION_EXPLANATION_COUNT_MISMATCH',
        expected: Number(report?.projectedDecisionCount || 0),
        actual: decisionExplanations.length,
      });
    }
    decisionExplanations.forEach((explanation, index) => {
      if (text(explanation?.schemaVersion) !== 'DecisionTimeExplanationV1') {
        pushFatal('REPORT_FACT_MISSING', {
          reason: 'DECISION_EXPLANATION_SCHEMA_MISSING',
          index,
        });
      }
      const actualFactIds = new Set(
        (Array.isArray(explanation?.actual?.factIds)
          ? explanation.actual.factIds
          : [])
          .map(text)
          .filter(Boolean),
      );
      (Array.isArray(explanation?.actual?.numericTokens)
        ? explanation.actual.numericTokens
        : []
      ).forEach((token, tokenIndex) => {
        const factId = text(token?.sourceFactId || token?.sourceEventId);
        if (!factsById.has(factId)) {
          pushFatal('REPORT_FACT_INVENTED', {
            reason: 'DECISION_EXPLANATION_NUMBER_FACT_MISSING',
            index,
            tokenIndex,
            factId,
          });
        }
        if (factId && actualFactIds.size && !actualFactIds.has(factId)) {
          pushFatal('REPORT_FACT_OWNER_CONFLICT', {
            reason: 'DECISION_NUMBER_FACT_OUT_OF_SCOPE',
            index,
            tokenIndex,
            factId,
            actualFactIds: [...actualFactIds],
          });
        }
      });
      const predictedNumbers = Array.isArray(explanation?.predicted?.numbers)
        ? explanation.predicted.numbers
        : [];
      if (
        explanation?.predicted?.publicEvidenceAvailable === true &&
        predictedNumbers.length === 0
      ) {
        pushFatal('REPORT_NUMBER_SOURCE_MISSING', {
          reason: 'DECISION_PUBLIC_PREDICTION_MISSING',
          index,
        });
      }
      predictedNumbers.forEach((token, tokenIndex) => {
        const explanationId = text(explanation?.explanationId);
        const operands = Array.isArray(token?.operands) ? token.operands : [];
        if (
          typeof token?.value !== 'number' || !Number.isFinite(token.value) ||
          text(token?.sourceType) !== 'DECISION_TIME_PUBLIC_PROJECTION' ||
          !['ADD', 'SUBTRACT'].includes(text(token?.operation)) ||
          text(token?.sourceEventId) !== explanationId ||
          !text(token?.sourceFactId).startsWith(`${explanationId}:prediction:`) ||
          !text(token?.label) ||
          !text(token?.unit) ||
          !text(token?.derivationRule) ||
          !text(token?.tacticalConsequence) ||
          operands.length < 2 ||
          operands.some(operand =>
            !text(operand?.name) ||
            !Number.isFinite(Number(operand?.value)) ||
            !text(operand?.unit)
          )
        ) {
          pushFatal('REPORT_NUMBER_SOURCE_MISSING', {
            reason: 'DECISION_PREDICTION_SOURCE_INCOMPLETE',
            index,
            tokenIndex,
          });
        }
        if (
          publicProjection &&
          /HEPP|Pareto|normalizedUtility|candidateId|routeKey|dependencyKey/i.test(
            JSON.stringify(token),
          )
        ) {
          pushFatal('REPORT_VISIBILITY_LEAK', {
            reason: 'DECISION_PREDICTION_INTERNAL_TERM',
            index,
            tokenIndex,
          });
        }
      });
      if (
        text(explanation?.decisionKind) === 'LOST_OPPORTUNITY' &&
        (
          text(explanation?.selected?.name) !== '未能行动' ||
          text(explanation?.selected?.status) !== 'LOST_OPPORTUNITY' ||
          (Array.isArray(explanation?.selected?.targetNames) &&
            explanation.selected.targetNames.length > 0) ||
          predictedNumbers.length > 0
        )
      ) {
        pushFatal('REPORT_FACT_INVENTED', {
          reason: 'LOST_OPPORTUNITY_SELECTED_ACTION_CONTRADICTION',
          index,
        });
      }
      if (text(explanation?.decisionKind) === 'LOST_OPPORTUNITY') {
        const outOfScopeFactIds = (Array.isArray(explanation?.actual?.factIds)
          ? explanation.actual.factIds
          : [])
          .map(factId => text(factId))
          .filter(Boolean)
          .filter(factId => {
            const fact = factsById.get(factId);
            return !fact ||
              text(fact?.actorId) !== text(explanation?.actorId) ||
              !['lost_opportunity', 'blocked_action'].includes(text(fact?.eventKind));
          });
        if (outOfScopeFactIds.length) {
          pushFatal('REPORT_FACT_OWNER_CONFLICT', {
            reason: 'LOST_DECISION_ACTUAL_FACT_OUT_OF_SCOPE',
            index,
            factIds: outOfScopeFactIds,
          });
        }
      }
      if (
          publicProjection &&
        Object.hasOwn(explanation, 'candidateIds')
      ) {
        pushFatal('REPORT_VISIBILITY_LEAK', {
          reason: 'DECISION_EXPLANATION_CANDIDATE_IDS',
          index,
        });
      }
      const alternatives = Array.isArray(explanation?.alternatives)
        ? explanation.alternatives
        : [];
      if (alternatives.some(alternative => !text(alternative?.reason))) {
        pushFatal('REPORT_FACT_MISSING', {
          reason: 'DECISION_ALTERNATIVE_DIFFERENCE_MISSING',
          index,
        });
      }
      if (/^在当时可见的候选中选择了/.test(text(explanation?.comparisonEvidence?.explanation))) {
        pushFatal('REPORT_FACT_MISSING', {
          reason: 'DECISION_EXPLANATION_GENERIC_ONLY',
          index,
        });
      }
    });
    if (publicProjection) {
      const decisionTraceProjection = JSON.stringify(
        (Array.isArray(report?.narrativeChain) ? report.narrativeChain : [])
          .map(node => ({ decision: node?.decision, decisions: node?.decisions })),
      );
      if (/"(?:engineLabel|selectionLabel|rank|rankGap|reasonCode|reasonChecked|tradeoffVector|candidateId)"/.test(decisionTraceProjection)) {
        pushFatal('REPORT_VISIBILITY_LEAK', {
          reason: 'PLAYER_DECISION_TRACE_INTERNAL_FIELD',
        });
      }
      if (/非支配筛选/.test(decisionTraceProjection)) {
        pushFatal('REPORT_VISIBILITY_LEAK', {
          reason: 'PLAYER_DECISION_TRACE_INTERNAL_TERM',
        });
      }

      const leakedResourceLocations = [];
      const inspectVisibleUnits = (units, location) => {
        (Array.isArray(units) ? units : []).forEach((unit, index) => {
          const isEnemy = text(unit?.side).toLowerCase() === 'enemy';
          if (!isEnemy) return;
          if (text(unit?.resourceVisibility) !== 'HIDDEN' || unit?.resources !== null) {
            leakedResourceLocations.push(`${location}[${index}]`);
          }
        });
      };
      inspectVisibleUnits(report?.finalSummary?.sides?.enemy?.units, 'finalSummary.enemy.units');
      inspectVisibleUnits(report?.finalSummary?.summons, 'finalSummary.summons');
      (Array.isArray(report?.roundOverview) ? report.roundOverview : []).forEach((row, rowIndex) => {
        inspectVisibleUnits(row?.units?.enemy, `roundOverview[${rowIndex}].enemy.units`);
      });
      inspectVisibleUnits(report?.aiStructuredSummary?.sides?.enemy?.units, 'aiStructuredSummary.enemy.units');
      const hiddenRoundResourceLocations = [];
      const enemyNames = (report?.finalSummary?.sides?.enemy?.units || [])
        .map(unit => text(unit?.name))
        .filter(Boolean);
      (Array.isArray(report?.roundOverview) ? report.roundOverview : []).forEach((row, rowIndex) => {
        const enemyDelta = row?.resourceDeltaBySide?.enemy;
        if (
          enemyDelta &&
          typeof enemyDelta === 'object' &&
          !Array.isArray(enemyDelta) &&
          Object.entries(enemyDelta).some(([, delta]) => Number.isFinite(Number(delta)) && number(delta, 0) !== 0)
        ) {
          hiddenRoundResourceLocations.push(`roundOverview[${rowIndex}].resourceDeltaBySide.enemy`);
        }
        if (/(?:敌方|对方)[^；\n]*(?:魂力|体力|精神力)(?:净变化|变化|恢复|消耗|削减)/u.test(text(row?.summary))) {
          hiddenRoundResourceLocations.push(`roundOverview[${rowIndex}].summary`);
        }
        if (enemyNames.some(name => text(row?.passiveSummary).includes(`${name}自然恢复`))) {
          hiddenRoundResourceLocations.push(`roundOverview[${rowIndex}].passiveSummary`);
        }
        (Array.isArray(row?.resourceEvents) ? row.resourceEvents : []).forEach((event, eventIndex) => {
          if (text(event?.targetSide).toLowerCase() === 'enemy' || text(event?.resourceVisibility) === 'HIDDEN') {
            hiddenRoundResourceLocations.push(`roundOverview[${rowIndex}].resourceEvents[${eventIndex}]`);
          }
        });
      });
      if (hiddenRoundResourceLocations.length) {
        pushFatal('REPORT_VISIBILITY_LEAK', {
          reason: 'PLAYER_HIDDEN_ROUND_RESOURCE',
          locations: [...new Set(hiddenRoundResourceLocations)].slice(0, 64),
        });
      }
      const metricLocations = [
        ['finalSummary.sides.player.metric', report?.finalSummary?.sides?.player?.metric],
        ['finalSummary.sides.enemy.metric', report?.finalSummary?.sides?.enemy?.metric],
      ];
      metricLocations.forEach(([location, metric]) => {
        if (metric && metric.resourceRatio !== null && metric.resourceRatio !== undefined) {
          leakedResourceLocations.push(location);
        }
      });
      if (/(?:敌方：|敌方单位)[^\n]*(?:魂力|体力|精神力)\s*[+-]?\d/u.test(text(report?.finalSummary?.text))) {
        leakedResourceLocations.push('finalSummary.text');
      }
      if (leakedResourceLocations.length) {
        pushFatal('REPORT_VISIBILITY_LEAK', {
          reason: 'PLAYER_HIDDEN_RESOURCE_SNAPSHOT',
          locations: leakedResourceLocations,
        });
      }
      const summaryTermText = [
        text(report?.finalSummary?.text),
        text(report?.finalSummary?.advantage),
        text(report?.finalSummary?.nextIntents?.player),
        text(report?.finalSummary?.nextIntents?.enemy),
      ].join('\n');
      if (/(?:总体容量|当前战斗容量|当前局势)/u.test(summaryTermText)) {
        pushFatal('REPORT_TERM_UNDEFINED', {
          reason: 'PLAYER_SUMMARY_UNDEFINED_TERM',
        });
      }
      const invalidResourceSummaryLocations = [];
      (Array.isArray(report?.roundOverview) ? report.roundOverview : []).forEach((row, rowIndex) => {
        if (/资源净变化[+-]?\d/u.test(text(row?.summary))) {
          invalidResourceSummaryLocations.push(`roundOverview[${rowIndex}].summary`);
        }
        const bySide = row?.resourceDeltaBySide;
        if (!bySide || typeof bySide !== 'object' || Array.isArray(bySide)) {
          invalidResourceSummaryLocations.push(`roundOverview[${rowIndex}].resourceDeltaBySide`);
          return;
        }
        for (const side of ['player', 'enemy']) {
          const resources = bySide[side];
          if (!resources || typeof resources !== 'object' || Array.isArray(resources)) {
            invalidResourceSummaryLocations.push(`roundOverview[${rowIndex}].resourceDeltaBySide.${side}`);
            continue;
          }
          Object.entries(resources).forEach(([resource, delta]) => {
            if (!resource || resource === '未标明资源' || !Number.isFinite(Number(delta))) {
              invalidResourceSummaryLocations.push(`roundOverview[${rowIndex}].resourceDeltaBySide.${side}`);
            }
          });
        }
        if (/未标明资源/u.test(text(row?.summary))) {
          invalidResourceSummaryLocations.push(`roundOverview[${rowIndex}].summary`);
        }
      });
      if (invalidResourceSummaryLocations.length) {
        pushFatal('REPORT_NUMBER_SOURCE_MISSING', {
          reason: 'PLAYER_RESOURCE_DIMENSION_OR_SOURCE_MISSING',
          locations: invalidResourceSummaryLocations,
        });
      }
      if (/(?:HP|魂力|体力|精神力)\s*[-+]?\d+(?:\.\d+)?\/[-+]?\d+\.\d{3,}/u.test(text(report?.finalSummary?.text))) {
        pushFatal('REPORT_NUMBER_FORMAT_MISMATCH', {
          reason: 'PLAYER_FINAL_SUMMARY_TEXT_LONG_DECIMAL',
        });
      }
      const longDecimalLocations = [];
      const inspectPlayerText = (location, value) => {
        const visibleText = text(value);
        if (/\d+\.\d{3,}/u.test(visibleText)) {
          longDecimalLocations.push(location);
        }
      };
      (Array.isArray(report?.exchanges) ? report.exchanges : []).forEach((exchange, exchangeIndex) => {
        ['text', 'responseSummary', 'resultSummary', 'continuationSummary'].forEach(field =>
          inspectPlayerText(`exchanges[${exchangeIndex}].${field}`, exchange?.[field])
        );
        (Array.isArray(exchange?.targetGroups) ? exchange.targetGroups : []).forEach((group, groupIndex) => {
          ['text', 'responseSummary', 'resultSummary', 'continuationSummary'].forEach(field =>
            inspectPlayerText(`exchanges[${exchangeIndex}].targetGroups[${groupIndex}].${field}`, group?.[field])
          );
        });
      });
      (Array.isArray(report?.roundOverview) ? report.roundOverview : []).forEach((row, rowIndex) => {
        ['summary', 'passiveSummary'].forEach(field =>
          inspectPlayerText(`roundOverview[${rowIndex}].${field}`, row?.[field])
        );
      });
      (Array.isArray(report?.narrativeChain) ? report.narrativeChain : []).forEach((node, nodeIndex) => {
        inspectPlayerText(`narrativeChain[${nodeIndex}].settlement.declarationSummary`, node?.settlement?.declarationSummary);
        inspectPlayerText(`narrativeChain[${nodeIndex}].lostOpportunityReason`, node?.lostOpportunityReason);
        (Array.isArray(node?.settlement?.steps) ? node.settlement.steps : []).forEach((step, stepIndex) => {
          inspectPlayerText(`narrativeChain[${nodeIndex}].settlement.steps[${stepIndex}].text`, step?.text);
          inspectPlayerText(`narrativeChain[${nodeIndex}].settlement.steps[${stepIndex}].playerText`, step?.playerText);
        });
        (Array.isArray(node?.decision?.candidates) ? node.decision.candidates : []).forEach((candidate, candidateIndex) => {
          inspectPlayerText(`narrativeChain[${nodeIndex}].decision.candidates[${candidateIndex}].reasonText`, candidate?.reasonText);
          inspectPlayerText(`narrativeChain[${nodeIndex}].decision.candidates[${candidateIndex}].reasonPlayerText`, candidate?.reasonPlayerText);
        });
      });
      if (longDecimalLocations.length) {
        pushFatal('REPORT_NUMBER_FORMAT_MISMATCH', {
          reason: 'PLAYER_VISIBLE_TEXT_LONG_DECIMAL',
          locations: [...new Set(longDecimalLocations)].slice(0, 64),
        });
      }
      const playerReportText = [
        text(report?.battleHeadline),
        text(report?.finalSummary?.text),
        JSON.stringify(report?.aiStructuredSummary || {}),
      ].join('\n');
      if (/(?:引擎评分|可接受范围内选了当前动作|topRankedName|rankGap|normalizedUtility)/i.test(playerReportText)) {
        pushFatal('REPORT_DECISION_POSTHOC_JUSTIFICATION', {
          reason: 'PLAYER_INTERNAL_RANKING_OR_POSTHOC_SELECTION_TEXT',
        });
      }
    }
    const actualRounds = (Array.isArray(report?.roundOverview) ? report.roundOverview : []).map(row => number(row?.round, 0));
    const registryRounds = [...new Set(
      registry
        .map(fact => Math.max(0, number(fact?.round, 0)))
        .filter(round => round > 0),
    )].sort((left, right) => left - right);
    const expectedRounds = registryRounds.length
      ? registryRounds
      : Array.from({ length: Math.max(0, number(report?.actualRoundCount, 0)) }, (_, index) => index + 1);
    const expectedCount = Math.max(0, number(report?.actualRoundCount, 0));
    const contiguousRounds = expectedRounds.length === 0 ||
      expectedRounds.every((round, index) => index === 0 || round === expectedRounds[index - 1] + 1);
    if (
      JSON.stringify(expectedRounds) !== JSON.stringify(actualRounds) ||
      actualRounds.length !== expectedCount ||
      !contiguousRounds
    ) {
      pushFatal('ROUND_SUMMARY_MISSING', { expectedRounds, actualRounds });
    }
    const ownerRefs = new Map();
    const registerOwner = (ownerId, factId) => {
      const normalizedOwnerId = text(ownerId);
      const normalizedFactId = text(factId);
      if (!factsById.has(normalizedFactId)) {
        pushFatal('REPORT_FACT_INVENTED', { ownerId: normalizedOwnerId, factId: normalizedFactId });
        return;
      }
      if (!ownerRefs.has(normalizedFactId)) ownerRefs.set(normalizedFactId, []);
      ownerRefs.get(normalizedFactId).push(normalizedOwnerId);
    };
    (Array.isArray(report?.exchanges) ? report.exchanges : []).forEach(exchange => {
      (Array.isArray(exchange?.factIds) ? exchange.factIds : []).forEach(factId => registerOwner(exchange?.exchangeId, factId));
      const exchangeFactIds = new Set(Array.isArray(exchange?.factIds) ? exchange.factIds.map(text) : []);
      const targetGroups = Array.isArray(exchange?.targetGroups) ? exchange.targetGroups : [];
      const sharedFactIds = new Set(
        (Array.isArray(exchange?.sharedFactIds) ? exchange.sharedFactIds : []).map(text).filter(Boolean),
      );
      const targetGroupIds = new Set();
      const targetGroupFactOwners = new Map();
      targetGroups.forEach((group, groupIndex) => {
        const targetId = text(group?.targetId);
        const targetName = text(group?.targetName);
        const targetKey = targetId || targetName;
        if (!targetKey || targetGroupIds.has(targetKey)) {
          pushFatal('REPORT_FACT_OWNER_CONFLICT', {
            exchangeId: exchange?.exchangeId,
            reason: 'TARGET_GROUP_DUPLICATE',
            groupIndex,
            targetId,
            targetName,
          });
        } else {
          targetGroupIds.add(targetKey);
        }
        const groupFactIds = Array.isArray(group?.factIds) ? group.factIds.map(text).filter(Boolean) : [];
        const seenInGroup = new Set();
        groupFactIds.forEach(factId => {
          if (!exchangeFactIds.has(factId)) {
            pushFatal('REPORT_FACT_INVENTED', {
              exchangeId: exchange?.exchangeId,
              reason: 'TARGET_GROUP_FACT_OUTSIDE_EXCHANGE',
              factId,
            });
            return;
          }
          if (seenInGroup.has(factId)) {
            pushFatal('REPORT_FACT_OWNER_CONFLICT', {
              exchangeId: exchange?.exchangeId,
              reason: 'TARGET_GROUP_FACT_DUPLICATE',
              factId,
            });
            return;
          }
          seenInGroup.add(factId);
          const owners = targetGroupFactOwners.get(factId) || [];
          owners.push(targetKey);
          targetGroupFactOwners.set(factId, owners);
          const fact = factsById.get(factId);
          const actorIsTarget = targetGroups.some(targetGroup =>
            factActorBelongsToTarget(projectionDirectory, fact, targetGroup)
          );
          const responseOwnedByActor =
            responseEventKinds.has(text(fact?.eventKind)) &&
              (text(fact?.eventKind) !== 'reaction_window' || actorIsTarget) ||
            ['REACTION', 'COUNTER'].includes(text(fact?.actionRole).toUpperCase()) &&
              (text(fact?.eventKind) !== 'reaction_window' || actorIsTarget) ||
            ['summon_create', 'summon_end'].includes(text(fact?.eventKind)) &&
              text(fact?.actorId) !== text(exchange?.actorId);
          if (Array.isArray(fact?.targetIds) && fact.targetIds.length > 1 && !responseOwnedByActor) {
            if (!sharedFactIds.has(factId)) {
              pushFatal('REPORT_FACT_MISSING', {
                exchangeId: exchange?.exchangeId,
                reason: 'MULTI_TARGET_SHARED_FACT_NOT_REGISTERED',
                factId,
              });
            } else {
              pushFatal('REPORT_FACT_OWNER_CONFLICT', {
                exchangeId: exchange?.exchangeId,
                reason: 'MULTI_TARGET_SHARED_FACT_IN_TARGET_GROUP',
                factId,
              });
            }
            return;
          }
          const directOwners = targetGroups.filter(targetGroup =>
            responseOwnedByActor
              ? factActorBelongsToTarget(projectionDirectory, fact, targetGroup)
              : factDirectlyBelongsToTarget(fact, targetGroup)
          );
          const targetMatches = directOwners.length
            ? directOwners.some(targetGroup =>
                text(targetGroup?.targetId) === targetId &&
                text(targetGroup?.targetName) === targetName
              )
            : responseOwnedByActor
            ? factActorBelongsToTarget(
                projectionDirectory,
                fact,
                { targetId, targetName },
              )
            : factBelongsToTarget(
                projectionDirectory,
                fact,
                { targetId, targetName },
              );
          if (!targetMatches) {
            pushFatal('REPORT_FACT_OWNER_CONFLICT', {
              exchangeId: exchange?.exchangeId,
              reason: 'TARGET_GROUP_TARGET_MISMATCH',
              factId,
              targetId,
              targetName,
              factTargetIds: unique(fact?.targetIds || []),
              factTargetName: text(fact?.targetName),
            });
          }
        });
      });
      targetGroupFactOwners.forEach((owners, factId) => {
        if (owners.length > 1) {
          pushFatal('REPORT_FACT_OWNER_CONFLICT', {
            exchangeId: exchange?.exchangeId,
            reason: 'TARGET_GROUP_FACT_CROSS_CONTAMINATION',
            factId,
            owners,
          });
        }
      });
      if (targetGroups.length > 1) {
        const groupedFactIds = new Set(targetGroupFactOwners.keys());
        [...exchangeFactIds]
          .map(factId => factsById.get(factId))
          .filter(fact =>
            fact &&
            !['action_start', 'charge_start'].includes(text(fact?.eventKind)) &&
            Array.isArray(fact?.targetIds) &&
            fact.targetIds.length === 1 &&
            fact.targetIds[0] !== text(exchange?.actorId) &&
            !sharedFactIds.has(fact.factId) &&
            !['round_summary', 'resource_change', 'round_recover', 'action_cost'].includes(text(fact?.eventKind)),
          )
          .forEach(fact => {
            if (!groupedFactIds.has(fact.factId)) {
              pushFatal('REPORT_FACT_MISSING', {
                exchangeId: exchange?.exchangeId,
                reason: 'TARGET_GROUP_FACT_UNGROUPED',
                factId: fact.factId,
                targetId: fact.targetIds[0],
              });
            }
        });
      }
    });
    (Array.isArray(report?.roundOverview) ? report.roundOverview : []).forEach(round => {
      (Array.isArray(round?.canonicalFactIds) ? round.canonicalFactIds : []).forEach(factId => registerOwner(`round:${number(round?.round, 0)}`, factId));
      (Array.isArray(round?.factIds) ? round.factIds : []).forEach(factId => {
        if (!factsById.has(text(factId))) pushFatal('REPORT_FACT_INVENTED', { ownerId: `round:${round?.round}`, factId });
      });
    });
    (Array.isArray(report?.finalSummary?.canonicalFactIds) ? report.finalSummary.canonicalFactIds : [])
      .forEach(factId => registerOwner('final-summary', factId));
    factsById.forEach((fact, factId) => {
      const owners = ownerRefs.get(factId) || [];
      const canonicalOwner = text(fact?.canonicalFactOwner);
      if (owners.length === 0) {
        pushFatal('REPORT_FACT_MISSING', { factId, reason: 'DETAILED_OWNER_MISSING' });
      } else if (owners.length !== 1 || owners[0] !== canonicalOwner) {
        pushFatal('REPORT_FACT_OWNER_CONFLICT', { factId, canonicalOwner, owners });
      }
      const detailRefs = (Array.isArray(fact?.projectionRefs) ? fact.projectionRefs : [])
        .filter(ref => text(ref?.projection) === 'DETAIL');
      if (detailRefs.length !== 1 || text(detailRefs[0]?.ownerId) !== canonicalOwner) {
        pushFatal('REPORT_FACT_OWNER_CONFLICT', { factId, reason: 'DETAIL_REFERENCE_INVALID' });
      }
    });
    if (publicProjection) {
      const serialized = JSON.stringify(report);
      /* internalSummonIdPattern 带 ^ 锚，对整段序列化串 .test() 永不命中——
         该门禁此前形同虚设。改用非锚定形式扫描嵌入出现。 */
      if (/(?:structured-summon|battle-summon|summon-instance|preview-summon):/i.test(serialized)) {
        pushFatal('REPORT_VISIBILITY_LEAK', { reason: 'INTERNAL_SUMMON_ID' });
      }
      /* 效果实例 ID 不带召唤前缀，旧门禁抓不到它，实测能一路漏到玩家界面。 */
      if (/:skill:/.test(serialized)) {
        pushFatal('REPORT_VISIBILITY_LEAK', { reason: 'INTERNAL_EFFECT_INSTANCE_ID' });
      }
      if (/"ruleCode"|"developerDetail"|"rawDecision"|"candidateId"/.test(serialized)) {
        pushFatal('PLAYER_INTERNAL_RESULT_LEAK', { reason: 'INTERNAL_DECISION_OR_RULE_DATA' });
      }
      /* 玩家侧泄漏扫描的覆盖面必须跟着投影结构走：
         玩家现在读到的文本来自因果链的步骤与排除原因，扫描范围同步过去，
         否则撤掉旧投影等于把这道门禁一起废掉。 */
      const projectedText = [
        ...(Array.isArray(report?.exchanges) ? report.exchanges : []).flatMap(exchange => [
          exchange?.text,
          exchange?.responseSummary,
          exchange?.resultSummary,
          exchange?.continuationSummary,
        ]),
        ...(Array.isArray(report?.narrativeChain) ? report.narrativeChain : []).flatMap(node => [
          node?.settlement?.declarationSummary,
          node?.lostOpportunityReason,
          ...(Array.isArray(node?.settlement?.steps) ? node.settlement.steps : [])
            .flatMap(step => [step?.text, step?.playerText]),
          ...(Array.isArray(node?.decision?.candidates) ? node.decision.candidates : [])
            .flatMap(candidate => [candidate?.reasonText, candidate?.reasonPlayerText]),
        ]),
        text(report?.battleHeadline),
        text(report?.finalSummary?.text),
      ].map(text).join('\n');
      if (/\b(?:PENDING|DECLARED|SUCCESS|FAILURE|FAILED|ABORTED|BLOCKED|LOST|COMPLETED|NO_EFFECT|RESISTED|IMMUNE)\b/.test(projectedText)) {
        pushFatal('PLAYER_INTERNAL_RESULT_LEAK', { reason: 'UNRESOLVED_RESULT_STATE' });
      }
      if (/\b(?:CONTROLLED|INCAPACITATED|UNAVAILABLE):/i.test(projectedText)) {
        pushFatal('PLAYER_INTERNAL_RESULT_LEAK', { reason: 'RAW_INCAPACITY_REASON' });
      }
    }
    const aiSerialized = JSON.stringify(report?.aiStructuredSummary || {});
    if (/scoreAudit|candidateId|ruleCode|formulaTrace|normalizedUtility|objectiveUtility|rawDecision/i.test(aiSerialized)) {
      pushFatal('AI_SUMMARY_INTERNAL_DATA_LEAK');
    }
    const structuredSummary = report?.aiStructuredSummary;
    if (
      !structuredSummary ||
      text(structuredSummary?.schemaVersion) !== 'AIPlayerSummaryV1' ||
      JSON.stringify(structuredSummary).includes('candidateId')
    ) {
      pushFatal('AI_SUMMARY_INTERNAL_DATA_LEAK', {
        reason: 'STRUCTURED_SUMMARY_INVALID',
      });
    }
    /*
     * 链路诊断门禁。
     *
     * 对账原先只是 DTO 里的数据，没有任何东西消费它——检测器做了却没接线，
     * 等于预演与运行时分叉可以无限期存在而无人发现。这里把它接进审计：
     *   DEVELOPER  升为致命，调试时当场暴露
     *   PLAYER     只计数，不阻断玩家的战斗提交
     * 另外检查排除码转述表是否漂移：引擎新增或改名排除码时，
     * 静态说明表不会自动跟上，必须有信号提示表已过期。
     */
    const developerMode = report?.visibilityMode === 'DEVELOPER';
    const diagnostics = {
      unconfirmedPredictions: [],
      divergedMagnitudes: [],
      unknownRejectionCodes: [],
    };
    (Array.isArray(report?.narrativeChain) ? report.narrativeChain : []).forEach(node => {
      (Array.isArray(node?.reconciliation) ? node.reconciliation : []).forEach(row => {
        if (text(row?.status) === 'UNCONFIRMED') {
          diagnostics.unconfirmedPredictions.push({
            chainId: text(node?.chainId),
            round: number(node?.round, 0),
            actorName: text(node?.actorName),
            kind: text(row?.kind),
            targetName: text(row?.targetName),
            searchedEventKinds: Array.isArray(row?.searchedEventKinds) ? row.searchedEventKinds : [],
            /* 区分"引擎没产生这类事实"与"产生了但没匹配上"——
               前者是引擎问题，后者是对账的匹配问题，两者症状相同必须分开记。 */
            matchDiagnostic: row?.matchDiagnostic || null,
          });
        }
        if (row?.magnitude?.unexplained === true) {
          diagnostics.divergedMagnitudes.push({
            chainId: text(node?.chainId),
            round: number(node?.round, 0),
            actorName: text(node?.actorName),
            kind: text(row?.kind),
            targetName: text(row?.targetName),
            magnitude: row.magnitude,
          });
        }
      });
      (Array.isArray(node?.decision?.candidates) ? node.decision.candidates : []).forEach(candidate => {
        const code = text(candidate?.reasonCode);
        if (code && !candidate?.reasonChecked) diagnostics.unknownRejectionCodes.push(code);
      });
    });
    diagnostics.unknownRejectionCodes = unique(diagnostics.unknownRejectionCodes);

    /* 玩家文本里的内部码（T26 第 1 批，先只报警告、不阻断提交）：带下划线的大写码（RULE_ENGAGEMENT_TERMS）、
       【】里的英文动作码（【FEINT】）。只扫给人看的文字字段，id、事件种类、状态码这些结构字段不扫。 */
    diagnostics.internalCodeLeaks = [];
    {
      const textKeys = new Set(['text', 'summary', 'passiveSummary', 'playerText', 'reasonText', 'reasonPlayerText', 'aiLine', 'line',
        'headline', 'battleHeadline', 'outcomeSummary', 'declarationSummary', 'lostOpportunityReason', 'explanation', 'responseSummary',
        'resultSummary', 'continuationSummary', 'advantage', 'trend', 'intent', 'player', 'enemy', 'alternativeSummary',
        'truceResponse', 'terms', 'progress', 'truce', 'winTier']);
      const arrayTextKeys = new Set(['derivation', 'risks', 'tacticalWindows', 'settlementTexts', 'basis']);
      const codePattern = /(?<![A-Za-z0-9])[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+(?![A-Za-z0-9])|【[A-Z][A-Z_]{2,}】/;
      const visit = (value, path, key, parentKey, depth) => {
        if (diagnostics.internalCodeLeaks.length >= 64 || depth > 12 || value === null || value === undefined) return;
        if (typeof value === 'string') {
          if ((textKeys.has(key) || arrayTextKeys.has(parentKey)) && codePattern.test(value)) {
            diagnostics.internalCodeLeaks.push({ location: path, sample: value.match(codePattern)[0] });
          }
          return;
        }
        if (Array.isArray(value)) { value.forEach((item, index) => visit(item, `${path}[${index}]`, key, key, depth + 1)); return; }
        if (typeof value === 'object') Object.entries(value).forEach(([childKey, child]) => visit(child, path ? `${path}.${childKey}` : childKey, childKey, key, depth + 1));
      };
      ['battleHeadline', 'finalSummary', 'roundOverview', 'exchanges', 'narrativeChain', 'decisionExplanations', 'aiStructuredSummary']
        .forEach(field => visit(report?.[field], field, field, '', 0));
    }
    /* 因果链结算步骤里的长小数（T26 第 3 批）：只报警告、不判致命（不挡提交）；交锋文本与终局总结的长小数仍按原规则判致命。 */
    diagnostics.settlementStepLongDecimals = [];
    (Array.isArray(report?.narrativeChain) ? report.narrativeChain : []).forEach((node, nodeIndex) => {
      (Array.isArray(node?.settlement?.steps) ? node.settlement.steps : []).forEach((step, stepIndex) => {
        for (const key of ['text', 'playerText']) {
          const value = text(step?.[key]);
          const match = value.match(/\d+\.\d{3,}/u);
          if (match && diagnostics.settlementStepLongDecimals.length < 64) {
            diagnostics.settlementStepLongDecimals.push({ location: `narrativeChain[${nodeIndex}].settlement.steps[${stepIndex}].${key}`, sample: match[0] });
          }
        }
      });
    });

    if (developerMode) {
      diagnostics.unconfirmedPredictions.forEach(entry => pushFatal('PREDICTION_UNCONFIRMED', entry));
      diagnostics.divergedMagnitudes.forEach(entry => pushFatal('PREDICTION_MAGNITUDE_DIVERGED', entry));
      diagnostics.unknownRejectionCodes.forEach(code =>
        pushFatal('REJECTION_CODE_UNDOCUMENTED', { reasonCode: code }));
    }

    report.projectionStatus = fatals.length ? 'FAILED' : 'PASSED';
    const sealedProjection = publicProjection
      ? buildPublicReportDto(report)
      : report;
    const reportHash = runtime.hashBattleValue(sealedProjection);
    const sealedReportDto = runtime.freezeBattleValue(sealedProjection);
    const reportAudit = runtime.freezeBattleValue({
      passed: fatals.length === 0,
      fatalCount: fatals.length,
      fatals,
      /* 无论哪种模式都把诊断带出来：PLAYER 模式不阻断，但数据必须可取，
         否则"不阻断"就退化成"看不见"。 */
      diagnostics,
      diagnosticCount:
        diagnostics.unconfirmedPredictions.length +
        diagnostics.divergedMagnitudes.length +
        diagnostics.unknownRejectionCodes.length +
        diagnostics.internalCodeLeaks.length +
        diagnostics.settlementStepLongDecimals.length,
      reportHash,
      reportDto: sealedReportDto,
    });
    reportAuditAttestations.set(reportAudit, Object.freeze({
      reportDto: sealedReportDto,
      reportHash,
      sourceDraftHash: text(sealedReportDto?.sourceDraftHash),
    }));
    return reportAudit;
  }

  function verifyProjectionAttestation(reportAudit = {}, expectedDraftHash = '') {
    const attestation = reportAudit && typeof reportAudit === 'object'
      ? reportAuditAttestations.get(reportAudit)
      : null;
    return Boolean(
      attestation &&
      Object.isFrozen(reportAudit) &&
      Object.isFrozen(reportAudit.reportDto) &&
      attestation.reportDto === reportAudit.reportDto &&
      attestation.reportHash === text(reportAudit.reportHash) &&
      attestation.sourceDraftHash === text(expectedDraftHash) &&
      text(reportAudit.reportDto?.sourceDraftHash) === text(expectedDraftHash),
    );
  }


  /* 界面里同意罢手（BattleUI resolveTruce → 直接平局裁断，不跑战报）后补发给 AI 的摘要（T26 第 3b 批，方案 A）。
     previousSummary：上一次结算的 aiStructuredSummary（界面内存里 BattleUI.state.actualBattleResult；不进 MVU）。
     只有它就是这次「待回应」那份（mechanicFacts.truce 正是这名提议者的待回应句）时才在它上面改：truceResponse、mechanicFacts.truce
     换成同意句，终局写法换成罢手平局；否则 summary 为 null，界面只发 battle_result 加这一句事实。
     返回 { battleResult, summary, fact }，句子都出自本模块（truceSentence、terminalOutcomeText、latestSideIntent 的罢手写法）。 */
  function buildTruceAcceptedSummary(previousSummary = null, { proposer = '', proposerSide = '' } = {}) {
    const side = text(proposerSide);
    const responderSide = side === 'team_player' ? 'team_enemy' : side === 'team_enemy' ? 'team_player' : '';
    const fact = truceSentence('accepted', proposer, side, responderSide);
    const truceTerminal = { terminal: true, status: 'TRUCE', winner: 'draw' };
    const outcome = terminalOutcomeText(truceTerminal);
    const battleResult = `${outcome}（${fact}）`;
    const pendingSentence = truceSentence('pending', proposer, side, responderSide);
    const usable = previousSummary && typeof previousSummary === 'object' && !Array.isArray(previousSummary) &&
      text(previousSummary.schemaVersion) === 'AIPlayerSummaryV1' && text(previousSummary?.mechanicFacts?.truce) === pendingSentence;
    if (!usable) {
      return { battleResult, summary: { schemaVersion: 'AIPlayerSummaryV1', outcomeSummary: outcome, truceResponse: fact, mechanicFacts: { truce: fact } }, fact, basedOnPrevious: false };
    }
    const settled = latestSideIntent([], [], new Map(), truceTerminal, 'player');
    const summary = {
      ...cloneValue(previousSummary),
      headline: outcome,
      outcomeSummary: outcome,
      nextIntents: { player: settled, enemy: settled },
      // 罢手成立即终局：待回应那一刻的风险与战术窗口（「敌方仍有可行动威胁」等）已不成立，不再带给 AI。
      risks: [],
      tacticalWindows: [],
      truceResponse: fact,
      mechanicFacts: { ...cloneValue(previousSummary.mechanicFacts || {}), truce: fact },
    };
    return { battleResult, summary, fact, basedOnPrevious: true };
  }

  root.__LWCS_BATTLE_REPORT__ = Object.freeze({
    buildTruceAcceptedSummary,
    narrativeSummaryForAI,
    narrativeSummaryText,
    version: reportSchemaVersion,
    visibilityModes,
    reportTermDictionary,
    build,
    buildProjectionSet,
    auditProjection,
    verifyProjectionAttestation,
    candidateDisplayLabel,
    reconcileDecision,
    summarizeReconciliation,
    buildThreatContext,
    buildRemainingHpIndex,
    buildNarrativeChain,
    buildDecisionTimeExplanations,
    projectNarrativeChainForVisibility,
    buildPipelineStats,
    buildBattleHeadline,
    groupStepsByTarget,
    adaptDecisionTrace,
    adaptLinearDecisionTrace,
  });
})();
