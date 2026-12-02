/* 两只钟 v0（新方案，12-02）：给一个局面读「离这场胜负条件还有多远」。不进打包、不接决策入口，只给第 1 刀量（算式与例子：project-state/lwcs/钟v0-算式与真实数-20261202.md）。
   每个人先填家底（12 样，全部读当场的公式与字段），再让双方从这一刻起按家底往下走：谁先走完自己的胜负条件就是谁赢。
   走的时候只用期望与把握（没有掷骰、没有逐个做法的选择）：挨打累计 D、波动 V、还站着的把握 = Φ((耐久 − D) ÷ √(V + (τD)²))。
   看不准的那一份（骰子之外：打法好坏、读数不准）用一个公共系数 ε 取固定的 14 个点求期望，所以把握不会硬跳（点不随局面变，读数随血单调）。
   没有「对每个候选再推一遍」的循环；伤害按每一对人读公式（1v1 2 对、2v2 8 对）。 */
(function () {
  'use strict';
  const root = typeof globalThis !== 'undefined' ? globalThis : this;
  const VERSION = 'clock-v0.7';
  const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
  const num = value => (Number.isFinite(Number(value)) ? Number(value) : 0);
  // 标准正态分布函数（与 BattlePreview standardNormalCdf 同式）。
  function cdf(value) {
    if (value > 8) return 1;
    if (value < -8) return 0;
    const x = Math.abs(value) / Math.SQRT2, t = 1 / (1 + 0.3275911 * x);
    const erf = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
    return value >= 0 ? (1 + erf) / 2 : (1 - erf) / 2;
  }
  // 可调的只有这几个（在随机中局对真打胜率的 Brier 上校过，不在第 1 刀的题上校）：TAU 挨打累计的相对不确定、EPS 双方公共系数的标准差、PRESS_W 压满没压满的模糊度、
  // MODE_POWER 打 / 帮 / 控分行动的陡度、HORIZON 最多往后看几回合、END_WEIGHT 把握一样时按战后家底分高下的小系数、STA_W 体力花销的相对不确定（力竭那条线的模糊度 = STA_W × 累计花掉的体力）、ANSWER_PRIOR 接招习惯里掺几次「挑挨得少的」。FORM false = 不算真身。
  const ANSWER_PRIOR = 2;
  const DEFAULTS = Object.freeze({ FORM: true, PRESS_W: 0.5, MODE_POWER: 8, TAU: 0.25, EPS: 1.3, HORIZON: 30, END_WEIGHT: 0.02, STA_W: 1 });
  const modules = () => ({ P: root.__LWCS_BATTLE_PREVIEW__, D: root.__LWCS_BATTLE_DECISION__ });
  const DAMAGE = '伤害结算';
  const isGroup = effect => /群体|全场/.test(String(effect?.目标 || ''));
  const damageEffects = skill => (Array.isArray(skill?._效果数组) ? skill._效果数组 : []).filter(effect => String(effect?.原型 || '') === DAMAGE && !effect?.触发方式);
  const stateFx = state => state?.战斗效果 || {};
  const remaining = state => { const value = Number(state?.duration ?? state?.持续回合); return Number.isFinite(value) ? value : 999; };

  const stealthOf = unit => Object.entries(unit?.状态效果 || {}).some(([key, state]) => /隐匿|隐身|潜行/.test(String(state?.状态名称 || state?.状态 || key || '')) || num(stateFx(state).stealth_level) > 0 || stateFx(state).探查屏蔽 === true);
  // 家底第 11 样（限时表）：ahead 回合之后还挂着的状态；openSpirit：没开武魂的按「下一次出手或接招就开」读（开武魂不占行动）。
  function unitAfter(unit, ahead, options = {}) {
    const states = unit?.状态效果 || {};
    let changed = false;
    const kept = {};
    for (const key of Object.keys(states)) {
      const state = states[key];
      if (options.openSpirit && state?.__武魂未释放 === true) { changed = true; continue; }
      if (ahead > 0 && remaining(state) <= ahead) { changed = true; continue; }
      kept[key] = state;
    }
    if (!changed) return unit;
    const next = { ...unit, 状态效果: kept };
    // 面板是按状态算好存着的，换了状态要按结算那一份重算。
    try { next.final = root.__LWCS_BATTLE_RUNTIME__.buildCombatFinalStats(next, num(options.tick)); } catch { /* 算不出就用原来的 */ }
    return next;
  }

  // ---------- 家底 ----------
  // 第 5 样：手里能打的招（花费、占几次行动、打几个人）；第 7 样治疗与护盾；第 8 样硬控。
  function movesOf(P, D, unit, opened) {
    const list = [{ key: '普攻', kind: 'BASIC_ATTACK', effects: [P.basicAttackEffect()], skill: null, soul: 0, mental: 0, turns: 1, group: false }];
    const heals = [], controls = [];
    let skills = [];
    try { skills = D.collectSkills(unit) || []; } catch { skills = []; }
    const sealed = Object.values(unit?.状态效果 || {}).some(state => stateFx(state).silence === true || stateFx(state).skill_seal === true);
    for (const skill of skills) {
      if (!skill || sealed || P.isPassiveSkill?.(skill) || P.suppressionBlocksSkill?.(unit, skill) || P.spiritBlocksSkill?.(opened, skill)) continue;
      let stages;
      try { stages = P.readSkillCostStages(skill, { costActor: unit }); } catch { continue; }
      if (stages?.非法项?.length) continue;
      const cost = resource => (stages?.启动?.[resource] === undefined ? 0 : Math.max(0, num(P.resolveSkillResourceCost(unit, resource, stages.启动[resource]))));
      const windup = Math.max(0, num(skill?.前摇 ?? skill?.cast_time)), turns = Math.max(1, Math.ceil(windup / (P.CONTINUOUS_ACTION_BUDGET || 40)));
      const row = { key: String(skill.魂技名 || skill.name || ''), kind: 'RELEASE_SKILL', skill, soul: cost('魂力'), mental: cost('精神力'), turns };
      const hits = damageEffects(skill);
      if (hits.length) list.push({ ...row, effects: hits, group: hits.some(isGroup), cover: hits.some(effect => /全场/.test(String(effect?.目标 || ''))) ? 2.6 : 1.8 });
      for (const effect of skill._效果数组 || []) {
        if (effect?.触发方式) continue;
        const prototype = String(effect?.原型 || ''), amount = () => num(P.parseSignedValue(effect.数值, 1));
        if (prototype === '资源变化' && /生命/.test(String(effect.资源 || '')) && amount() > 0) heals.push({ ...row, effect, group: isGroup(effect), self: /自身/.test(String(effect.目标 || '')), shield: false });
        if (prototype === '护盾变化' && amount() > 0) heals.push({ ...row, effect, group: isGroup(effect), self: /自身/.test(String(effect.目标 || '')), shield: true });
        if (prototype === '状态施加' && !/自身/.test(String(effect.目标 || '')) && P.hardControlEffect?.(effect)) controls.push({ ...row, effect, rounds: Math.max(1, num(effect.持续回合) || 1) });
      }
    }
    return { list, heals, controls };
  }
  function buildUnit(P, D, world, entry, line) {
    const unit = entry.unit, id = String(P.unitId(unit)), hpMax = Math.max(1, num(P.readHpMax(unit))), hp = Math.max(0, num(P.readHp(unit)));
    const runtime = unit.__battleRuntime || {}, states = Object.values(unit.状态效果 || {});
    const hidden = runtime.spiritHidden === true && P.spiritUnreleased?.(unit) === true;
    const opened = unitAfter(unit, 0, { openSpirit: !hidden }), kit = movesOf(P, D, unit, opened);
    const sta = Math.max(0, num(P.readResource(unit, '体力'))), staMax = Math.max(1, num(P.readResourceMax(unit, '体力')));
    const soulMax = Math.max(0, num(P.readResourceMax(unit, '魂力'))), menMax = Math.max(0, num(P.readResourceMax(unit, '精神力')));
    const natural = P.naturalRecoveryRatios?.(unit) || {};
    // 第 2 样：每回合自动增减；第 4 样里「控制还剩几回合」；第 9 样里「几回合不能接招」。
    let tick = 0, tickRounds = 0, stun = 0, mute = 0, revive = 0;
    const expiries = new Set();
    for (const state of states) {
      const fx = stateFx(state), left = remaining(state);
      if (left > 0 && left < 60) expiries.add(Math.max(1, Math.min(6, Math.round(left))));
      const change = num(fx.hot_heal_ratio) * hpMax - num(fx.dot_damage) - num(fx.dot_damage_ratio) * hpMax;
      if (change) { tick += change; tickRounds = Math.max(tickRounds, Math.min(20, left)); }
      if (fx.skip_turn === true || fx.cannot_act === true) stun = Math.max(stun, Math.min(6, left));
      if (fx.cannot_react === true) mute = Math.max(mute, Math.min(6, left));
      revive += Math.max(0, num(fx.revive_count)) * num(fx.revive_heal_ratio);
    }
    let upkeep = 0, upkeepMental = 0;
    for (const effect of Object.values(unit.持续效果 || {})) {
      const raw = effect?.维持消耗, costs = raw && typeof raw === 'object' ? raw.维持 || raw : {};
      if (costs.魂力 !== undefined) upkeep += Math.max(0, num(P.resolveSkillResourceCost?.(unit, '魂力', costs.魂力)));
      if (costs.精神力 !== undefined) upkeepMental += Math.max(0, num(P.resolveSkillResourceCost?.(unit, '精神力', costs.精神力)));
    }
    const opportunity = runtime.naturalOpportunity, pending = Number(opportunity?.round) === Number(world?.回合 || 0) && ['PENDING', 'EXECUTING'].includes(String(opportunity?.status || ''));
    const charge = unit.蓄力技能 && typeof unit.蓄力技能 === 'object' && !P.isFeint?.(unit.蓄力技能) ? unit.蓄力技能 : null;
    const summon = P.isSummonUnit(unit) === true;
    return {
      id, unit, opened, side: entry.side, summon, name: P.unitName(unit), hp, hpMax, shield: Math.max(0, num(P.readShield?.(unit))), floor: Math.max(0, Math.min(hp, line)), line,
      // 第 1 样：免死按每次一成生命、复活按复活给的份额，折进耐久。
      extra: Math.max(0, num(P.deathSaveCount?.(unit))) * 0.1 * hpMax + revive * hpMax,
      sta, staMax, soul: Math.max(0, num(P.readResource(unit, '魂力'))), soulMax, men: Math.max(0, num(P.readResource(unit, '精神力'))), menMax,
      staRegen: (num(natural.体力) || 0.005) * staMax, soulRegen: num(natural.魂力) * soulMax, menRegen: num(natural.精神力) * menMax, upkeep, upkeepMental,
      tick, tickRounds, stun, mute: Math.max(mute, stun), expiries: [...expiries].sort((a, b) => a - b).slice(0, 3), kit, pending, order: num(opportunity?.sequence), pressed: Math.max(0, num(runtime.pressure?.used)), pressedFrom: runtime.pressure?.from && typeof runtime.pressure.from === 'object' ? runtime.pressure.from : {},
      habit: (runtime.answerLog || []).reduce((sum, kind) => { sum.total += 1; if (sum[kind] !== undefined) sum[kind] += 1; return sum; }, { total: 0, DEFEND: 0, EVADE: 0, DEFLECT: 0, TAKE: 0 }),
      // 体力减半只在「从一成以上跌到一成以下」那一次触发：已经砍过、或这一刻本来就在一成以下的，不会再砍。
      soulCut: !!runtime.lowResourceStaminaCut?.sp || num(P.readResource(unit, '魂力')) < 0.1 * soulMax, menCut: !!runtime.lowResourceStaminaCut?.men || num(P.readResource(unit, '精神力')) < 0.1 * menMax,
      soulBasic: Math.max(0, num(P.basicSoulCost?.(unit, 'BASIC_ATTACK'))), soulDefend: Math.max(0, num(P.basicSoulCost?.(unit, 'DEFEND'))), soulEvade: Math.max(0, num(P.basicSoulCost?.(unit, 'EVADE'))), tired: !!unit?.状态效果?.[P.SOUL_EXHAUST_KEY],
      hidden, charge, chargeTurns: charge ? Math.max(1, Math.ceil(num(charge.cast_time ?? charge.remainingCastTime) / (P.CONTINUOUS_ACTION_BUDGET || 40))) : 0,
      mode: String(unit?.行动模式 || ''), host: summon ? String(P.unitId(unit?.__宿主) || '') : '', windows: summon ? Math.max(0, num(unit.召唤窗口运行态?.remainingWindows ?? unit.剩余窗口 ?? unit.__来源状态?.duration ?? 1)) : 999,
    };
  }
  // 真身（第 5、11 样）：名字带「真身」、付得起、没开着的，用真规则预演一次，读开了之后的面板。
  function formOf(P, D, world, unit, kit) {
    if (P.isSummonUnit(unit) || Object.keys(unit.持续效果 || {}).some(key => /真身/.test(key) || /真身/.test(String(unit.持续效果[key]?.来源技能 || unit.持续效果[key]?.name || '')))) return null;
    const skill = (() => { try { return (D.collectSkills(unit) || []).find(item => /真身/.test(String(item?.魂技名 || item?.name || ''))); } catch { return null; } })();
    if (!skill || P.suppressionBlocksSkill?.(unit, skill)) return null;
    try {
      const stages = P.readSkillCostStages(skill, { costActor: unit }), cost = (phase, resource) => (stages?.[phase]?.[resource] === undefined ? 0 : Math.max(0, num(P.resolveSkillResourceCost(unit, resource, stages[phase][resource]))));
      const soul = cost('启动', '魂力'), mental = cost('启动', '精神力');
      if (soul > num(P.readResource(unit, '魂力')) || mental > num(P.readResource(unit, '精神力'))) return null;
      const id = P.unitId(unit), result = P.projectConditionedAction({ worldSnapshot: world, actorId: id, actionRole: 'ACTIVE', declaration: { actorId: id, actionKind: 'RELEASE_SKILL', targetIds: [id], skill }, cacheResult: false, captureDependencies: false, buildOperationGraph: false });
      const after = P.findUnit(result.afterSnapshot, id);
      return after ? { unit: after, soul, mental, upkeep: cost('维持', '魂力'), upkeepMental: cost('维持', '精神力') } : null;
    } catch { return null; }
  }
  // 一对人：甲打乙一次（第 3、5、9、10 样）。每招：原伤（公式）、命中、接招留下几成（防或闪，乙挑挨得少的）、折到每次行动的期望与波动、花费、占压时间。
  function pairOf(P, a, b, av, bv, ahead, count, only = null, wantsBreak = false) {
    const react = ahead >= b.mute, rows = [];
    // 隐匿：单体招打不到（BattlePreview stealthBlocksSingleTarget；有探查手段的照打）。
    const unseen = stealthOf(bv) && !/探查|破隐|看破|神识锁定|感知反制/.test([av?.探查能力, av?.感知能力, av?.破隐能力].concat(av?.探查反制 || []).map(value => String(value || '')).join('|')) && !Object.values(av?.状态效果 || {}).some(state => stateFx(state).探查反制 === true || stateFx(state).sense_pierce === true);
    const staminaOf = kind => { try { return Math.max(0, num(P.actionStaminaCost?.(bv, kind, av))); } catch { return 0; } }, defendSta = react ? staminaOf('DEFEND') : 0, evadeSta = react ? staminaOf('EVADE') : 0;
    for (const move of a.kit.list) {
      if (only && !only.has(move.key)) continue;
      if (unseen && !move.group) continue;
      const declaration = { actorId: a.id, actionKind: move.kind, targetIds: [b.id], ...(move.skill ? { skill: move.skill } : {}) };
      let raw = 0;
      for (const effect of move.effects) {
        if (!effect) continue;
        try {
          raw += Math.max(0, num(P.buildDamageBasis(move.skill ? { ...effect, 所属技能: move.skill } : effect, av, bv, null, { basisView: 'RUNTIME_ACTUAL', snapshotRevision: 'clock',
            resourceDriveEnabled: !!move.skill, targetCount: move.group ? count : 1, actionDamageMultiplier: 1, reactionDamageMultiplier: 1 })?.operands?.rawDamage));
        } catch { /* 读不出就当这一段没有 */ }
      }
      if (!(raw > 0)) continue;
      let hit = 1, guard = 1, dodge = 0, windup = 10, press = 0;
      try { hit = clamp(num(P.estimateHitProbability(av, bv, move.effects[0])) || 1, 0.02, 1); } catch { hit = 1; }
      if (react) {
        try { guard = clamp(num(P.calculateDefenseDamageMultiplier(bv, av, false, raw / b.hpMax)), 0, 1); } catch { guard = 1; }
        try { dodge = clamp(num(P.calculateDodgeProbability(bv, av, false, declaration)), 0, 0.97); } catch { dodge = 0; }
      }
      // 第 9 样：怎么接——公开的接招习惯（__battleRuntime.answerLog 最近 8 次）加 ANSWER_PRIOR 次「挑挨得最少的」。
      let deflect = 1;
      if (react && b.habit.DEFLECT > 0) { try { deflect = clamp(num(P.deflectOutcome?.(bv, av, declaration)?.multiplier ?? 1), 0, 1); } catch { deflect = 1; } }
      const mix = b.habit, best = 1 - dodge < guard ? 'EVADE' : 'DEFEND', total = mix.total + ANSWER_PRIOR;
      const pe = react ? (mix.EVADE + (best === 'EVADE' ? ANSWER_PRIOR : 0)) / total : 0, pd = react ? (mix.DEFEND + (best === 'DEFEND' ? ANSWER_PRIOR : 0)) / total : 0, pf = react ? mix.DEFLECT / total : 0;
      const keep = react ? pe * (1 - dodge) + pd * guard + pf * deflect + Math.max(0, 1 - pe - pd - pf) : 1;
      let holds = 0;
      if (react) { try { holds = P.guardHolds(raw / b.hpMax, guard) ? 1 : 0; } catch { holds = 1; } }
      const worked = react ? pe * dodge + pd * holds + pf : 0;
      const answerSoul = pd * b.soulDefend + pe * b.soulEvade, answerSta = pd * defendSta + pe * evadeSta;
      // 破防（有这条胜负条件才读）：这一招的伤害类型、防住了按防住后落下的几成、没防住按整下（BattlePreview guardBreakRatio）。
      let breakP = 0;
      if (wantsBreak) { try { const ratio = num(P.guardBreakJudgement(av, move.effects[0], bv, false, { landedShare: 1 })?.ratio), open = cdf((ratio - 1) / 0.1), held = cdf((ratio * guard - 1) / 0.1); breakP = hit * (pd * held + pe * (1 - dodge) * open + Math.max(0, 1 - pe - pd - pf) * open); } catch { breakP = 0; } }
      const land = hit * (1 - pe * dodge), each = raw * hit * keep / Math.max(1e-9, land), evades = pe > 0.5;
      try { windup = Math.max(1, num(P.actionWindup(av, declaration, { travel: false })) || 10); } catch { windup = 10; }
      // 占压时间（BattleRuntime recordPressure）：群体招按分摊后的伤害算威胁；接了按满、硬吃按 PRESS_TAKE_SHARE；不能接招的不记。
      if (react) { try { press = Math.max(0, num(P.pressTime(av, move.group && count > 1 ? { ...declaration, targetIds: Array(count).fill(b.id) } : declaration, bv, null))) * (1 - (1 - num(P.PRESS_TAKE_SHARE ?? 0.5)) * mix.TAKE / total); } catch { press = 0; } }
      rows.push({ answerSta, breakP, threat: raw / b.hpMax / Math.max(1e-9, num(P.PRESS_THREAT_BASE) || 0.0375), worked, answerSoul, key: move.key, skill: move.skill, soul: move.soul, mental: move.mental, turns: move.turns, group: move.group, cover: move.cover || 1, raw, hit, guard, dodge, evades, land, each, mean: each * land / move.turns,
        vari: each * each * Math.max(0.02, land * (1 - land)) / move.turns, windup, press: press / move.turns });
    }
    rows.sort((x, y) => y.mean - x.mean);
    let counter = 0;
    if (react) { try { counter = clamp(num(P.counterOpeningProbability(bv, av, { actorId: a.id, actionKind: 'BASIC_ATTACK', targetIds: [b.id] }, {})), 0, 1); } catch { counter = 0; } }
    const stamina = Math.max(0, num(P.actionStaminaCost?.(av, P.actionStaminaNature?.({ actionKind: 'BASIC_ATTACK', actorId: a.id, targetIds: [b.id] }) || 'BASIC', bv)));
    // 第 8 样：硬控对这个人的成功率（成功率 × 抗性与驱动 × 打得中 × 没闪开），折成每次行动夺走几次行动。
    const controls = a.kit.controls.map(row => {
      let chance = 0;
      try {
        chance = clamp(num(P.normalizeEffectProbability(row.effect.成功率 ?? row.effect.触发概率, 1)) * num(P.stateApplicationProbabilityMultiplier(bv, row.effect, av)), 0, 1) * clamp(num(P.estimateHitProbability(av, bv, row.effect)) || 1, 0.02, 1);
        if (react) chance *= 1 - clamp(num(P.calculateDodgeProbability(bv, av, false, { actorId: a.id, actionKind: 'RELEASE_SKILL', targetIds: [b.id], skill: row.skill })), 0, 0.97);
      } catch { chance = 0; }
      if (unseen && !isGroup(row.effect)) chance = 0;
      return { row, chance };
    });
    return { controls, rows, counter, stamina, skillStamina: Math.max(stamina, num(P.actionStaminaCost?.(av, 'ATTACK', bv))),
      basicWindup: Math.max(1, num(P.basicAttackWindup?.(av)) || 10) };
  }
  const SIDES = ['team_player', 'team_enemy'];

  // ---------- 读一个局面 ----------
  function prepare(world, options = {}) {
    const { P, D } = modules(), config = { ...DEFAULTS, ...(options.config || {}) };
    const units = [];
    for (const entry of P.listUnits(world)) {
      if (!SIDES.includes(entry.side) || !P.isBattleCapable(entry.unit)) continue;
      // 护卫的召唤物不出手；自主行动的自己有顺位，协同攻击的跟着主人打。
      if (P.isSummonUnit(entry.unit) && !['自主行动', '协同攻击'].includes(String(entry.unit?.行动模式 || ''))) continue;
      let line = 0;
      try { line = Math.max(0, num(P.calculateNonlethalHpFloor(world, entry.unit, {}))); } catch { line = 0; }
      const built = buildUnit(P, D, world, entry, line);
      if (config.FORM) built.form = formOf(P, D, world, built.unit, built.kit);
      units.push(built);
    }
    units.forEach((unit, index) => { unit.index = index; });
    for (const unit of units) unit.hostIndex = unit.host ? units.findIndex(other => other.id === unit.host) : -1;
    const all = {};
    const objectives = P.normalizeBattleObjectives(world?.胜负条件 || {}, world), text = JSON.stringify(objectives), wantsBreak = text.includes('GUARD_BROKEN');
    for (const side of SIDES) all[side] = P.listUnits(world).filter(entry => entry.side === side && !P.isSummonUnit(entry.unit));
    const cuts = [...new Set([0, ...units.flatMap(unit => unit.expiries)])].sort((a, b) => a - b).slice(0, 4);
    // 每一段（限时状态到点处切开）× 每一对敌人读一次公式。
    const pairs = cuts.map(ahead => {
      const views = units.map(unit => unitAfter(unit.unit, ahead, { openSpirit: !unit.hidden }));
      const counts = {};
      for (const side of SIDES) counts[side] = Math.max(1, units.filter(unit => unit.side === side && !unit.summon).length);
      return units.map((a, i) => units.map((b, j) => (a.side === b.side ? null : Object.assign(pairOf(P, a, b, views[i], views[j], ahead, counts[b.side], null, wantsBreak), { summonTarget: b.summon }))));
    });
    // 群体招：对面都站着时打到的人加起来。
    for (const table of pairs) for (const row of table) {
      const cells = row.filter(Boolean);
      for (const cell of cells) {
        for (const move of cell.rows) move.total = move.group ? cells.reduce((sum, other) => sum + (other.summonTarget ? 0 : other.rows.find(entry => entry.key === move.key)?.mean || 0), 0) : move.mean;
        const seat = cells.filter(other => !other.summonTarget).length, solo = move => (move.group ? move.mean / Math.min(1, move.cover / Math.max(1, seat)) : move.mean);
        cell.many = cell.rows.slice().sort((x, y) => y.total - x.total);
        cell.rows.sort((x, y) => solo(y) - solo(x));
      }
    }
    // 真身开了之后：自己打人 ×out、挨打 ×in（按第 0 段最重那招对第一个敌人读）。
    for (const unit of units) for (const heal of unit.kit.heals) heal.full = units.map(other => { const face = Math.max(0, num(P.parseSignedValue(heal.effect.数值, other.hpMax))); return heal.shield ? Math.min(face, 0.6 * other.hpMax) : Math.min(face, other.hpMax) * (num(P.healingMultiplierForUnit?.(other.unit)) || 1); });
    for (const a of units) {
      const b = units.find(unit => unit.side !== a.side && !unit.summon);
      a.weak = { out: 1, in: 1 }; a.faint = { out: 1, in: 1 };
      if (!b) { a.form = null; continue; }
      const self = unitAfter(a.unit, 0, { openSpirit: !a.hidden }), other = unitAfter(b.unit, 0, { openSpirit: !b.hidden }), base = pairs[0][a.index][b.index], back = pairs[0][b.index][a.index];
      const ratio = view => {
        const mine = new Set([base.rows[0]?.key, '普攻']), theirs = new Set([back.rows[0]?.key, '普攻']);
        const formed = pairOf(P, a, b, view, other, 0, 1, mine), formedBack = pairOf(P, b, a, other, view, 0, 1, theirs), top = (list, key) => list.find(row => row.key === key) || list[0];
        const up = base.rows[0] && formed.rows[0] ? formed.rows[0].mean / Math.max(1e-9, base.rows[0].mean) : 1, down = back.rows[0] && formedBack.rows[0] ? top(formedBack.rows, back.rows[0].key).mean / Math.max(1e-9, back.rows[0].mean) : 1;
        return { out: clamp(up, 0.05, 6), in: clamp(down, 0.15, 8) };
      };
      const withPanel = (key, panel) => { const view = { ...self, 状态效果: { ...(self.状态效果 || {}), [key]: { 状态: key, 状态名称: key, 类型: 'neutral', duration: 99, 面板修改比例: { ...panel }, 面板固定修正: {} } } }; try { view.final = root.__LWCS_BATTLE_RUNTIME__.buildCombatFinalStats(view, num(world?.当前世界tick)); } catch { /* 用原来的 */ } return view; };
      if (a.form) { Object.assign(a.form, ratio(unitAfter(a.form.unit, 0, { openSpirit: true }))); if (!(a.form.out / a.form.in > 1.1)) a.form = null; }
      // 力竭：魂力付不起一次防御的人，力 ×0.8、防 ×0.5、敏 ×0.8（BattlePreview SOUL_EXHAUST_PANEL）。已经力竭的就在面板里了。
      if (!a.summon && !a.tired && P.SOUL_EXHAUST_PANEL) a.weak = ratio(withPanel(P.SOUL_EXHAUST_KEY || '__auto__:力竭', P.SOUL_EXHAUST_PANEL));
      // 体力低于三成开始掉面板（staminaScaleForUnit）：量一档 ×0.75，中间按幂次插。
      if (!a.summon) a.faint = ratio(withPanel('__钟体力低', { str: 0.75, def: 0.75, agi: 0.75 }));
    }
    const ctx = { P, D, world, config, units, cuts, pairs, objectives, all, wantsBreak, wantsBurst: text.includes('HIT_SHARE_AT_OR_ABOVE'), escape: null };
    ctx.won = compileGroup(ctx, objectives.victory, 'team_player'); ctx.lost = compileGroup(ctx, objectives.defeat, 'team_enemy');
    if (text.includes('WITHDRAW_SUCCESS')) ctx.escape = { team_player: withdrawRate(ctx, 'team_player'), team_enemy: withdrawRate(ctx, 'team_enemy') };
    return ctx;
  }
  // 撤离：有这条胜负条件时，每回合试一次，每人按最难甩开的那个追兵读 BattlePreview estimateWithdrawal 的把握。
  function withdrawRate(ctx, side) {
    const { P, units } = ctx, own = units.filter(unit => unit.side === side && !unit.summon), foes = units.filter(unit => unit.side !== side && !unit.summon);
    if (!own.length || !foes.length) return 0;
    let total = 0;
    for (const unit of own) { let worst = 1; for (const foe of foes) { try { worst = Math.min(worst, num(P.estimateWithdrawal(unit.unit, foe.unit)?.successProbability)); } catch { worst = Math.min(worst, 0.3); } } total += worst; }
    return total / own.length;
  }

  // 一条胜负条件：先编成「读这一刻状态 → 已经满足的把握」的函数（谁在名单里、开局就有的记录，都只查一次）。
  function compileCondition(ctx, condition, groupSide) {
    const { P, world, units, all } = ctx, own = condition.side === 'PLAYER' ? 'team_player' : condition.side === 'ENEMY' ? 'team_enemy' : '';
    if (condition.type === 'WITHDRAW_SUCCESS') { const side = own || groupSide; return state => 1 - Math.exp(-state.escapes[side]); }
    const ids = new Set((condition.targetIds || []).map(String));
    const listed = (own ? all[own] : [...all.team_player, ...all.team_enemy]).map(entry => entry.unit).filter(unit => !ids.size || ids.has(String(P.unitId(unit))) || ids.has(String(P.unitName(unit))));
    if (!listed.length) return () => 0;
    const indexOf = unit => units.findIndex(entry => entry.unit === unit), every = condition.scope === 'ALL';
    const combine = make => {
      const readers = listed.map(unit => make(unit, indexOf(unit)));
      if (readers.length === 1) return readers[0];
      return state => { let value = 1; for (const read of readers) value *= every ? read(state) : 1 - read(state); return every ? value : 1 - value; };
    };
    const standing = listed.map(indexOf).filter(index => index >= 0), anyStanding = state => { let none = 1; for (const index of standing) none *= 1 - state.alive[index]; return 1 - none; };
    const always = value => () => value;
    switch (condition.type) {
      case 'TEAM_INCAPACITATED': case 'UNIT_INCAPACITATED': return combine((unit, index) => (index < 0 ? always(1) : state => 1 - state.alive[index]));
      case 'TEAM_DEAD': case 'UNIT_DEAD': return combine((unit, index) => (index < 0 ? always(P.isDead?.(unit) || num(P.readHp(unit)) <= 0 ? 1 : 0) : units[index].line > 0 ? always(0) : state => state.dead[index]));
      case 'HP_RATIO_AT_OR_BELOW': return combine((unit, index) => (index < 0 ? always(num(P.readHp(unit)) / Math.max(1, num(P.readHpMax(unit))) <= condition.threshold + 1e-9 ? 1 : 0) : state => state.below(units[index], condition.threshold * units[index].hpMax)));
      case 'UNIT_DAMAGED': return combine((unit, index) => { const base = num(condition.baselineHp?.[P.unitId(unit)] ?? condition.baselineHp?.[P.unitName(unit)] ?? P.readHpMax(unit)); return num(P.readHp(unit)) < base - 1e-9 ? always(1) : index < 0 ? always(0) : state => 1 - Math.exp(-state.hits[index]); });
      case 'RESOURCE_RATIO_AT_OR_BELOW': return combine((unit, index) => {
        if (index < 0) return always(0);
        const entry = units[index], max = condition.resource === '魂力' ? entry.soulMax : condition.resource === '体力' ? entry.staMax : entry.menMax, key = condition.resource === '魂力' ? 'soul' : condition.resource === '体力' ? 'sta' : 'men';
        return state => cdf((condition.threshold * max - state[key][index]) / Math.max(1e-9, 0.06 * max));
      });
      case 'ROUND_REACHED': return state => (state.roundEnd && state.elapsed >= condition.round ? (condition.requireActive === false ? 1 : anyStanding(state)) : 0);
      case 'ATTACKS_ENDURED': {
        const names = new Set(listed.map(unit => P.unitName(unit))), before = Object.entries(world?.攻击记录?.次数 || {}).reduce((sum, [name, value]) => sum + (names.has(name) ? 0 : num(value)), 0);
        const foes = own === 'team_player' ? 'team_enemy' : 'team_player', width = Math.max(0.5, 0.25 * Math.sqrt(Math.max(1, condition.count)));
        return state => cdf((before + state.attacks[foes] - condition.count + 0.5) / width) * anyStanding(state);
      }
      // 逼出武魂：忍着不开的人，掉到一半生命以下就当逼出来了（没有别的读数可用，v0 的假设）。
      case 'SPIRIT_RELEASED': return combine((unit, index) => (index < 0 ? always(0) : !P.spiritUnreleased?.(unit) ? always(1) : state => state.below(units[index], 0.5 * units[index].hpMax)));
      // 单次伤害门槛：到这一刻为止，有一下过线的累计把握。
      case 'HIT_SHARE_AT_OR_ABOVE': return combine((unit, index) => (num(world?.攻击记录?.单次伤害?.[P.unitName(unit)]) >= condition.threshold - 1e-9 ? always(1) : index < 0 ? always(0) : state => 1 - Math.exp(-state.burst(units[index], condition.threshold))));
      case 'GUARD_BROKEN': return combine((unit, index) => (world?.攻击记录?.破防?.[P.unitName(unit)] ? always(1) : index < 0 ? always(0) : state => 1 - Math.exp(-state.breaks[index])));
      default: return always(0);
    }
  }
  function compileGroup(ctx, group, side) {
    const list = (group?.conditions || []).map(condition => compileCondition(ctx, condition, side)), every = group?.logic === 'ALL';
    if (!list.length) return () => 0;
    if (list.length === 1) return list[0];
    return state => { let value = 1; for (const read of list) value *= every ? read(state) : 1 - read(state); return every ? value : 1 - value; };
  }

  // 走一遍：eps 给 team_player 的输出 ×e^(eps/2)、team_enemy ×e^(−eps/2)。返回两边赢的把握与结束时剩的家底。
  function run(ctx, eps, trace = null, focus = null) {
    const { P, world, units, cuts, pairs, objectives, config } = ctx, n = units.length, budget = P.CONTINUOUS_ACTION_BUDGET || 40;
    const scale = { team_player: Math.exp(eps / 2), team_enemy: Math.exp(-eps / 2) };
    const damage = new Float64Array(n), vari = new Float64Array(n), hits = new Float64Array(n), blows = new Float64Array(n), breaks = new Float64Array(n);
    const soul = Float64Array.from(units, unit => unit.soul), men = Float64Array.from(units, unit => unit.men), sta = Float64Array.from(units, unit => unit.sta), shield = Float64Array.from(units, unit => unit.shield);
    const alive = new Float64Array(n).fill(1), dead = new Float64Array(n), pressFrom = new Float64Array(n * n), controlled = new Float64Array(n);
    const actCount = new Float64Array(n), windows = Float64Array.from(units, unit => unit.windows);
    const spent = new Float64Array(n), fit = new Float64Array(n).fill(1), swing = Float64Array.from(units, (unit, index) => { const foe = units.findIndex(other => other.side !== unit.side && !other.summon); return Math.max(1e-6, foe < 0 ? 0.005 * unit.staMax : pairs[0][index][foe]?.stamina || 0.005 * unit.staMax); });
    const formed = new Float64Array(n), outMul = new Float64Array(n).fill(1), inMul = new Float64Array(n).fill(1), rates = new Float64Array(n), cutSoul = new Float64Array(n), cutMen = new Float64Array(n);
    const attacks = { team_player: 0, team_enemy: 0 }, escapes = { team_player: 0, team_enemy: 0 }, bursts = units.map(() => []);
    const capacity = unit => Math.max(0, unit.hp - unit.floor) + unit.extra;
    const spread = index => Math.sqrt(vari[index] + (config.TAU * damage[index]) ** 2 + 1e-9);
    let now = 0;
    for (const unit of units) for (const [id, time] of Object.entries(unit.pressedFrom)) { const source = units.find(other => other.id === String(id)); if (source) pressFrom[unit.index * n + source.index] += Math.max(0, num(time)); }
    const payStamina = (index, value) => { const paid = Math.min(sta[index], Math.max(0, value)); sta[index] -= paid; spent[index] += paid; };
    const refresh = index => {
      const unit = units[index], took = Math.max(0, damage[index]);
      // 一下都没挨中的把握（挨中次数按期望 λ、近似泊松）= e^(−λ)；挨中过的那份按正态：条件均值 = 挨的 ÷ (1 − e^(−λ))，
      // 条件波动 = 每下 × √Var(N | N≥1) 与 TAU × 条件均值（读数误差）合起来。耐久 ≤ 0（切磋压到线上）的人只有一下都没挨中才站着。
      const lam = Math.max(1e-9, blows[index]), clean = Math.exp(-lam), struck = Math.max(1e-9, 1 - clean), each = took / lam, mean = took / struck;
      const countVar = Math.max(0, (lam + lam * lam) / struck - (lam / struck) ** 2), wide = Math.sqrt(each * each * countVar + (config.TAU * mean) ** 2 + 1e-9);
      const stand = took <= 0 ? 1 : clean + struck * cdf((capacity(unit) - mean) / wide);
      // 体力见底也倒：只在回合开头判（BattleRuntime settleStaminaExhaustion：付不起一记普攻的人精疲力尽），回合中途花到 0 不当场倒。
      const stamina = fit[index];
      // 倒下的人治不回来：站着的把握只降不升。
      alive[index] = unit.summon && windows[index] <= 1e-6 ? 0 : Math.min(alive[index], stand * stamina);
      dead[index] = took <= 0 ? 0 : 1 - cdf((unit.hp + unit.extra - took) / spread(index));
    };
    const startRound = num(objectives.startRound), nowRound = num(world?.回合), cap = Math.max(1, objectives.maxRounds - Math.max(0, nowRound - startRound) + 1);
    const state = { alive, dead, soul, men, sta, hits, breaks, attacks, escapes, roundEnd: false, elapsed: 0,
      below: (unit, hpLine) => { const room = unit.hp - hpLine, took = damage[unit.index]; return room <= 0 ? 1 : took <= 0 ? 0 : cdf((took - room) / spread(unit.index)); },
      burst: (unit, threshold) => bursts[unit.index].reduce((sum, row) => sum + row.weight * cdf((row.share / threshold - 1) / 0.25), 0) };
    // 付得起几成：这一刻的魂力、精神力放得下这招几次（不到一次按比例），开局就不够的按离够的远近。
    const afford = (index, soulCost, mentalCost) => {
      const unit = units[index];
      let part = 1;
      if (soulCost > 0) part = Math.min(part, clamp((unit.soul / soulCost - 0.9) / 0.1, 0, 1), clamp(soul[index] / soulCost, 0, 1));
      if (mentalCost > 0) part = Math.min(part, clamp((unit.men / mentalCost - 0.9) / 0.1, 0, 1), clamp(men[index] / mentalCost, 0, 1));
      return part;
    };
    // 还站着几个对手：两个以上群体招按「加起来」算，只剩一个按打一个人算，中间按比例掺。
    const crowd = index => { let sum = 0; for (let at = 0; at < n; at += 1) if (units[at].side !== units[index].side && !units[at].summon) sum += alive[at]; return sum; };
    const seats = {}; for (const side of SIDES) seats[side] = Math.max(1, units.filter(unit => unit.side !== side && !unit.summon).length);
    const boostOf = (row, index, standing) => (row.group ? Math.min(1, row.cover / Math.max(1, standing)) / Math.min(1, row.cover / seats[units[index].side]) : 1);
    const mixMean = (index, cell) => {
      const standing = crowd(index), theta = seats[units[index].side] < 2 ? 0 : clamp(standing - 1, 0, 1);
      let value = 0;
      for (const [rows, whole, many] of [[cell.many, theta, true], [cell.rows, 1 - theta, false]]) { let rest = whole; for (const row of rows) { if (rest <= 1e-6) break; const part = Math.min(rest, whole * afford(index, row.soul, row.mental)); value += part * (many ? row.total : row.mean) * boostOf(row, index, standing); rest -= part; } }
      return value;
    };
    const bySeat = {}; for (const side of SIDES) bySeat[side] = units.filter(unit => unit.side !== side && !unit.summon).map(unit => unit.index);
    const placeOf = index => focus?.[units[index].side] || bySeat[units[index].side];
    let wonBy = 0, lostBy = 0, win = 0, lose = 0, expected = 0;
    const keepEnd = { team_player: 0, team_enemy: 0 };
    const share = side => { let have = 0, total = 0; units.forEach((unit, index) => { if (unit.side !== side || unit.summon) return; total += 1; have += alive[index] * clamp((capacity(unit) - Math.max(0, damage[index])) / unit.hpMax, 0, 1); }); return total ? have / total : 0; };
    const settle = () => {
      const gone = side => { let value = 1; for (let at = 0; at < n; at += 1) if (units[at].side === side && !units[at].summon) value *= 1 - alive[at]; return value; };
      const w = Math.max(wonBy, 1 - (1 - ctx.won(state)) * (1 - gone('team_enemy'))), l = Math.max(lostBy, 1 - (1 - ctx.lost(state)) * (1 - gone('team_player')));
      // 这一刻新满足的那份，按对方还没满足的把握计；同一刻两边都新满足的各分一半。
      const dw = w - wonBy, dl = l - lostBy, clash = objectives.resolutionPriority === 'DRAW_ON_CONFLICT' ? 0 : 1;
      win += dw * (1 - l); lose += dl * (1 - w) + clash * dl * dw;
      // 战后家底：赢的那份记我剩多少，输的那份记敌剩多少。
      if (dw > 1e-12) keepEnd.team_player += dw * (1 - l) * share('team_player');
      if (dl > 1e-12) keepEnd.team_enemy += (dl * (1 - w) + clash * dl * dw) * share('team_enemy');
      wonBy = w; lostBy = l;
    };
    const order = units.map((unit, index) => index).sort((x, y) => (units[x].order || 99) - (units[y].order || 99));
    const foesOf = (index, table) => { const list = []; for (let other = 0; other < n; other += 1) if (units[other].side !== units[index].side && !units[other].summon && alive[other] > 1e-4 && table[index][other]) list.push(other); return list; };
    const horizon = Math.min(config.HORIZON, cap);
    settle();
    let rates0 = null;
    for (let round = 0; round < horizon; round += 1) {
      now = round;
      // 回合开头判力竭：花了多少体力和挨打一样看不准（越往后越模糊），力竭不再是整回合的台阶。
      if (round > 0) for (let index = 0; index < n; index += 1) if (!units[index].summon) { fit[index] = Math.min(fit[index], cdf((sta[index] - swing[index]) / Math.max(0.1 * swing[index], config.STA_W * spent[index]))); refresh(index); }
      for (let index = 0; index < n; index += 1) {
        const unit = units[index];
        if (unit.summon) continue;
        const line = unit.soulDefend, dry = !unit.tired && line > 0 && unit.soulMax > line ? clamp((1.15 * line - soul[index]) / (0.3 * line), 0, 1) : 0;
        const ratio = clamp(sta[index] / unit.staMax * 0.5 / 0.3, 0, 1), start = clamp(unit.sta / unit.staMax * 0.5 / 0.3, 0, 1);
        const scaleOf = value => (value >= 0.5 ? 1 : value >= 0.3 ? 0.9 + (value - 0.3) * 0.5 : value >= 0.15 ? 0.75 + (value - 0.15) : 0.5 + value * 5 / 3);
        const faint = Math.log(Math.max(0.3, scaleOf(ratio) / scaleOf(start))) / Math.log(0.75), form = unit.form ? formed[index] : 0;
        outMul[index] = (1 + form * ((unit.form?.out || 1) - 1)) * (1 + dry * (unit.weak.out - 1)) * Math.pow(unit.faint.out, faint);
        inMul[index] = (1 + form * ((unit.form?.in || 1) - 1)) * (1 + dry * (unit.weak.in - 1)) * Math.pow(unit.faint.in, faint);
      }
      const rateTable = pairs[cuts.reduce((best, ahead, index) => (ahead <= round ? index : best), 0)];
      for (let index = 0; index < n; index += 1) {
        let reach = 1, sum = 0, tail = 0;
        for (const foe of placeOf(index)) {
          if (!rateTable[index][foe]) continue;
          tail = mixMean(index, rateTable[index][foe]) * inMul[foe];
          sum += reach * alive[foe] * tail; reach *= 1 - alive[foe];
        }
        rates[index] = (sum + reach * tail) * scale[units[index].side] * outMul[index];
      }
      if (!rates0) rates0 = Float64Array.from(rates);
      const table = rateTable;
      for (const index of order) {
        const unit = units[index];
        if (round === 0 && !unit.pending) continue; // 回合中段：这一回合已经出过手的人不再出手
        if (round < unit.stun) { for (let other = 0; other < n; other += 1) pressFrom[index * n + other] = 0; continue; } // 没能行动的这次也算轮过，压制清空
        if (unit.summon && (unit.mode === '协同攻击' || windows[index] <= 1e-6)) continue;
        let weight = (1 - Math.min(0.95, controlled[index])) * (unit.summon ? Math.min(1, windows[index]) : 1);
        if (unit.summon) windows[index] -= 1;
        if (alive[index] < 1e-5) continue;
        const foes = foesOf(index, table);
        if (!foes.length) continue;
        // 第 4 样：压制——被压掉的时间放不下一记普攻就丢这次行动，当场归占它时间的敌人（真规则归占得最多的一个；这里按占时的平方分，免得硬跳）。
        let pressedTime = 0;
        for (let other = 0; other < n; other += 1) pressedTime += pressFrom[index * n + other];
        const lost = pressedTime > 0 ? cdf((pressedTime - (budget - table[index][foes[0]].basicWindup)) / Math.max(1, config.PRESS_W * pressedTime)) : 0;
        if (lost > 0.001) {
          let total = 0, none = 1;
          const takers = [];
          for (const other of foes) {
            if (round < units[other].stun || units[other].charge) continue;
            const part = pressFrom[index * n + other] ** 2 * (1 - Math.min(0.95, controlled[other]));
            if (!(part > 0)) continue;
            takers.push([other, part]); total += part * alive[other]; none *= 1 - alive[other];
          }
          for (let other = 0; other < n; other += 1) pressFrom[index * n + other] = 0;
          const share = weight * lost;
          weight *= 1 - lost;
          if (total > 1e-12) for (const [other, part] of takers) {
            const mine = share * part * (1 - none) / total;
            // 丢行动的前提是那个人还站着：打回他头上的按「他站着」为条件，打别人的乘他站着的把握。
            if (mine * alive[other] > 0.002 && alive[index] > 1e-5) { const marks = foesOf(other, table); if (marks.length) { act(other, mine, marks, table, -1, index); settle(); } }
          }
        } else for (let other = 0; other < n; other += 1) pressFrom[index * n + other] = 0;
        if (alive[index] < 1e-5) continue;
        act(index, weight, foes, table, round);
        settle();
        if (!unit.summon) for (const other of units) {
          if (other.hostIndex !== index || other.mode !== '协同攻击' || windows[other.index] <= 1e-6 || alive[other.index] < 1e-5) continue;
          const follow = weight * alive[index], marks = foesOf(other.index, table);
          if (marks.length) { act(other.index, follow * Math.min(1, windows[other.index]), marks, table, round); settle(); }
          windows[other.index] -= follow;
        }
      }
      if (ctx.escape) for (const side of SIDES) { let standing = 0, total = 0; units.forEach((unit, index) => { if (unit.side === side && !unit.summon) { total += 1; standing += alive[index]; } }); escapes[side] += total ? ctx.escape[side] * standing / total : 0; }
      for (let index = 0; index < n; index += 1) {
        const unit = units[index];
        if (unit.tick && round < unit.tickRounds) { damage[index] = Math.max(Math.min(damage[index], unit.hp - unit.hpMax), damage[index] - unit.tick); if (unit.tick < 0) blows[index] += 1; }
        sta[index] = clamp(sta[index] + unit.staRegen, 0, unit.staMax);
        if (unit.form && formed[index] > 0) { const need = unit.form.upkeep; if (need > 0 && soul[index] < need) formed[index] = 0; else soul[index] -= need * formed[index]; }
        soul[index] = clamp(soul[index] + unit.soulRegen - unit.upkeep, 0, Math.max(unit.soulMax, unit.soul));
        men[index] = clamp(men[index] + unit.menRegen - unit.upkeepMental, 0, Math.max(unit.menMax, unit.men));
        for (const [pool, max, done, flag] of [[soul[index], unit.soulMax, cutSoul, unit.soulCut], [men[index], unit.menMax, cutMen, unit.menCut]]) {
          if (flag || !(max > 0)) continue;
          const reach = clamp((0.1 * max - pool) / (0.02 * max), 0, 1);
          if (reach > done[index]) { sta[index] *= 1 - 0.5 * (reach - done[index]); done[index] = reach; }
        }
        controlled[index] = Math.max(0, controlled[index] - 1);
        refresh(index);
      }
      state.roundEnd = true; state.elapsed = Math.max(0, nowRound + round - startRound);
      settle();
      if (trace) trace.push({ round, damage: [...damage], absorbed: units.map((unit, index) => unit.shield - shield[index]), soul: [...soul], sta: [...sta], alive: [...alive], acts: [...actCount], hits: [...hits], breaks: [...breaks], attacks: { ...attacks }, escapes: { ...escapes }, bursts: units.map(unit => bursts[unit.index].length), won: wonBy, lost: lostBy, win, lose });
      state.roundEnd = false;
      expected += (1 - wonBy) * (1 - lostBy);
      if (wonBy + lostBy - wonBy * lostBy > 0.99999) break;
    }
    // 走到头没分出来的：到了回合上限按规则（接满攻击次数的一方赢，其余平）；只是看不到那么远的也按平。
    const left = Math.max(0, 1 - win - lose);
    let draw = left;
    const holds = group => (group?.conditions || []).some(condition => condition.type === 'ATTACKS_ENDURED');
    if (horizon >= cap && holds(objectives.victory) !== holds(objectives.defeat)) { if (holds(objectives.victory)) win += left; else lose += left; draw = 0; }
    return { win, lose, draw, rounds: expected, own: { team_player: keepEnd.team_player + left * share('team_player'), team_enemy: keepEnd.team_enemy + left * share('team_enemy') } };

    // 一个人这次出手：帮人 / 控人 / 打，换算成池子的份额取最大的那样；打的按对面「威胁 ÷ 剩余」的次序分。
    function act(index, weight, foes, table, round, loser = -1) {
      actCount[index] += weight * alive[index] * (loser >= 0 ? alive[loser] : 1);
      const unit = units[index], factor = scale[unit.side] * outMul[index];
      // 抢来的那一下：只有两个对手时打回被压的人（拿去打另一个的话，「他还站着」反而更值钱，对面掉血会让我方更差）；三个以上照集火次序打，打别人的乘他站着的把握（丢行动要那个人还站着）。
      const back = loser >= 0 && seats[unit.side] <= 2;
      // 集火次序整场固定（focus：每边各一张「先打谁」的名次），不按残血临时换——换来换去会让「对面掉血」反而更差。
      const place = focus?.[unit.side], rank = (back ? [loser] : foes).map(target => ({ target, value: place ? -place.indexOf(target) : 0 })).sort((x, y) => y.value - x.value);
      const main = table[index][rank[0].target];
      // 第 12 样：蓄着的招——没到点的行动只是接着蓄，到点那次放出去。
      if (unit.charge && round >= 0) {
        const step = round - (unit.pending ? 0 : 1);
        if (step < unit.chargeTurns - 1) return;
        if (step === unit.chargeTurns - 1) { chargeLanded(index, rank, table, factor, weight); return; }
      }
      if (unit.form && formed[index] < 0.999) {
        const ready = (pool, cost) => (cost > 0 ? clamp((pool / cost - 0.9) / 0.1, 0, 1) : 1);
        const open = (1 - formed[index]) * Math.min(1, weight) * Math.min(ready(soul[index], unit.form.soul), ready(men[index], unit.form.mental));
        formed[index] += open; soul[index] -= unit.form.soul * open; men[index] -= unit.form.mental * open;
      }
      const standing = crowd(index), theta = seats[unit.side] < 2 || back ? 0 : clamp(standing - 1, 0, 1);
      const planFor = target => {
        const plan = [];
        for (const [rows, whole, many] of [[table[index][target].many, theta, true], [table[index][target].rows, 1 - theta, false]]) {
          let rest = whole;
          for (const row of rows) {
            if (rest <= 1e-6) break;
            if (loser >= 0 && row.turns > 1) continue; // 接着动这一下不能起蓄力
            const part = Math.min(rest, whole * afford(index, row.soul, row.mental));
            if (part <= 1e-6) continue;
            plan.push({ row, part, value: (many ? row.total : row.mean) * boostOf(row, index, standing), boost: boostOf(row, index, standing) }); rest -= part;
          }
        }
        return plan;
      };
      const plan = planFor(rank[0].target);
      const strike = plan.reduce((sum, item) => sum + item.part * item.value, 0) * factor * inMul[rank[0].target];
      // 帮人 / 控人 划不划算：两边都按速率走时，谁先走完由「我方总输出 ÷ 对方总输出」定。改去帮人 = 我方少掉自己这一下、对方每回合少打进来 help；
      // 打、帮、控三样各有一个「改完之后的比」，按比的 MODE_POWER 次幂分这次行动（差得远就几乎全归大的，差不多就各占一点，不会硬跳）。
      let ownRate = 0, foeRate = 0;
      // 取舍按开局那一刻的速率算一次，整段不变（不随谁快倒了来回换）。
      for (let at = 0; at < n; at += 1) { if (units[at].side === unit.side) { if (at !== index) ownRate += rates0[at]; } else foeRate += rates0[at]; }
      const strikeValue = (ownRate + rates0[index]) / Math.max(1e-6, foeRate), ease = amount => ownRate / Math.max(0.02 * foeRate + 1e-6, foeRate - amount);
      const modes = [];
      for (const heal of unit.kit.heals) {
        const pay = afford(index, heal.soul, heal.mental);
        if (!(pay > 1e-6)) continue;
        const rows = [];
        for (let at = 0; at < n; at += 1) {
          if (units[at].side !== unit.side || units[at].summon || (heal.self && at !== index)) continue;
          const full = heal.full[at];
          if (full > 1e-6) rows.push({ at, full, room: (heal.shield ? Math.max(0, heal.full[at] - shield[at]) : Math.max(0, damage[at] + units[at].hpMax - units[at].hp)) });
        }
        if (!rows.length) continue;
        const face = heal.group ? rows.reduce((sum, item) => sum + item.full, 0) : Math.max(...rows.map(item => item.full));
        if (heal.group) for (const item of rows) item.amount = Math.min(item.full, item.room);
        else {
          // 灌水：缺得多的先补，补到一样缺再一起补；总量不超过一次治疗。
          let low = 0, high = Math.max(...rows.map(item => item.room));
          const poured = level => rows.reduce((sum, item) => sum + Math.max(0, item.room - level), 0);
          if (poured(0) > face) { for (let step = 0; step < 30; step += 1) { const mid = (low + high) / 2; if (poured(mid) > face) low = mid; else high = mid; } } else high = 0;
          for (const item of rows) item.amount = Math.max(0, item.room - high);
        }
        modes.push({ kind: 'HELP', heal, rows, pay, value: ease(face / heal.turns), part: clamp(rows.reduce((sum, item) => sum + item.amount, 0) / Math.max(1e-9, face), 0, 1) });
      }
      for (const { row, chance } of main.controls) {
        const pay = afford(index, row.soul, row.mental);
        if (!(chance > 0.02) || !(pay > 1e-6)) continue;
        const target = rank[0].target, gain = Math.max(0, row.rounds - controlled[target]) * chance / row.turns;
        if (gain > 1e-6) modes.push({ kind: 'CONTROL', row, target, gain, pay, value: ease(row.rounds * chance / row.turns * rates0[target]) });
      }
      if (modes.length) {
        const top = Math.max(strikeValue, ...modes.map(mode => mode.value)), power = mode => mode.pay * Math.pow(Math.max(0, mode.value) / Math.max(1e-9, top), config.MODE_POWER);
        const total = power({ pay: 1, value: strikeValue }) + modes.reduce((sum, mode) => sum + power(mode), 0), whole = weight;
        for (const mode of modes) {
          const share = whole * power(mode) / Math.max(1e-9, total) * (mode.kind === 'HELP' ? mode.part : 1);
          if (!(share > 1e-6)) continue;
          weight -= share;
          if (mode.kind === 'HELP') {
            const filled = Math.max(1e-9, mode.part);
            for (const item of mode.rows) {
              const given = item.amount / mode.heal.turns * share / filled * (item.at === index ? 1 : alive[index]);
              if (!(given > 0)) continue;
              if (mode.heal.shield) shield[item.at] += given; else damage[item.at] = Math.max(Math.min(damage[item.at], units[item.at].hp - units[item.at].hpMax), damage[item.at] - given);
              refresh(item.at);
            }
            soul[index] = Math.max(0, soul[index] - mode.heal.soul * share); men[index] = Math.max(0, men[index] - mode.heal.mental * share); payStamina(index, main.stamina * share);
          } else {
            controlled[mode.target] += mode.gain * share * alive[index];
            soul[index] = Math.max(0, soul[index] - mode.row.soul * share); men[index] = Math.max(0, men[index] - mode.row.mental * share); payStamina(index, main.skillStamina * share);
          }
        }
        if (trace) trace.modes = [...(trace.modes || []), `${round}:${unit.id.slice(-2)} w${whole.toFixed(2)} 打${strike.toFixed(0)}/${strikeValue.toFixed(3)} ${modes.map(mode => `${mode.kind === 'HELP' ? '帮' : '控'}${mode.value.toFixed(3)}×${(mode.part ?? 1).toFixed(2)}付${mode.pay.toFixed(2)}`).join(' ')}`];
        if (weight < 1e-5) { refresh(index); return; }
      }
      // 打谁：按次序，前面的都倒了才轮到后面的。share = 以这个人还站着为条件、这一下落到他头上的份额；自己的花费按「还有人可打」的把握付。
      let reach = 1;
      const any = Math.max(1e-9, 1 - rank.reduce((value, item) => value * (1 - alive[item.target]), 1));
      for (const item of rank) {
        if (reach <= 1e-4) break;
        const share = reach * weight * (loser >= 0 && item.target !== loser ? alive[loser] : 1), pay = share * alive[item.target] / (back ? 1 : any), pair = table[index][item.target];
        const up = alive[item.target];
        for (const { row, part, boost } of item === rank[0] ? plan : planFor(item.target)) {
          const targets = row.group ? rank.map(entry => entry.target) : [item.target];
          for (const target of targets) {
            const cell = table[index][target].rows.find(entry => entry.key === row.key);
            if (cell) strikeOn(index, target, cell, share * part * (target === item.target ? 1 : up), factor * boost, table);
          }
          soul[index] = Math.max(0, soul[index] - (row.skill ? row.soul / row.turns : unit.soulBasic) * part * pay); men[index] = Math.max(0, men[index] - row.mental / row.turns * part * pay);
          payStamina(index, (row.skill ? pair.skillStamina : pair.stamina) * part * pay);
        }
        // 这一下打他之前他已经倒了的那份才轮到后面的人（打完再看会把「刚打倒他」的这一下又算给下一个）。
        reach *= 1 - up;
      }
      refresh(index);
    }
    function strikeOn(from, target, cell, use, factor, table) {
      if (use <= 1e-6) return;
      const unit = units[target], soften = inMul[target], both = use;
      use *= alive[from];
      const mean = cell.mean * factor * use * soften, absorb = Math.min(shield[target], mean), through = mean - absorb;
      shield[target] -= absorb; damage[target] += through; vari[target] += cell.vari * factor * factor * use; hits[target] += use * cell.land; blows[target] += use * cell.land;
      attacks[units[from].side] += use * alive[target] / cell.turns; const heavy = cell.threat > 0 ? Math.min(1, cell.threat * outMul[from] * soften) / Math.min(1, cell.threat) : 1;
      pressFrom[target * n + from] += cell.press * heavy * use;
      if (ctx.wantsBurst) bursts[target].push({ weight: use * cell.land, share: cell.each * factor / unit.hpMax });
      payStamina(target, through * (num(P.INJURY_STAMINA_SHARE) || 0.35) * unit.staMax / unit.hpMax + (cell.answerSta || 0) * use);
      soul[target] = Math.max(0, soul[target] - (cell.answerSoul || 0) * use);
      if (ctx.wantsBreak) breaks[target] += use * (cell.breakP || 0);
      // 接住之后抓空当反打一记普攻。
      const basic = table[target][from]?.rows.find(entry => !entry.skill), chance = table[from][target].counter * (cell.worked ?? 0) * both * alive[target];
      if (basic && chance > 1e-5) {
        const value = basic.mean * scale[unit.side] * outMul[target] * inMul[from] * chance, cut = Math.min(shield[from], value);
        shield[from] -= cut; damage[from] += value - cut; vari[from] += basic.vari * chance; blows[from] += chance; { const own = table[from][target].counter * (cell.worked ?? 0) * use; payStamina(target, table[target][from].stamina * own); pressFrom[target * n + from] += table[target][from].basicWindup * own; }
        refresh(from);
      }
      refresh(target);
    }
    function chargeLanded(index, rank, table, factor, weight) {
      const unit = units[index], skill = unit.charge?.skill, hitsList = damageEffects(skill);
      if (!hitsList.length) return;
      const target = rank.find(item => (unit.charge.targetIds || []).map(String).includes(units[item.target].id))?.target ?? rank[0].target;
      let raw = 0;
      for (const effect of hitsList) { try { raw += Math.max(0, num(P.buildDamageBasis({ ...effect, 所属技能: skill }, unit.unit, units[target].unit, null, { basisView: 'RUNTIME_ACTUAL', snapshotRevision: 'clock', resourceDriveEnabled: true, targetCount: 1, actionDamageMultiplier: 1, reactionDamageMultiplier: 1 })?.operands?.rawDamage)); } catch { /* 读不出就不加 */ } }
      const sample = table[index][target].rows.find(entry => entry.skill) || table[index][target].rows[0];
      if (!(raw > 0) || !sample) return;
      const each = raw * (sample.evades ? 1 : sample.guard);
      strikeOn(index, target, { mean: each * sample.land, vari: each * each * Math.max(0.02, sample.land * (1 - sample.land)), land: sample.land, each, press: sample.press, turns: 1 }, weight, factor, table);
    }
  }

  // 每边的集火次序：头一个倒了才轮下一个；3 人以内每人都当一次头一个，多人只试「威胁 ÷ 打倒他要的时间」前两名。
  function focusOrders(ctx, side) {
    const { units, pairs } = ctx, foes = units.filter(unit => unit.side !== side && !unit.summon), own = units.filter(unit => unit.side === side);
    const worth = foe => own.reduce((sum, unit) => Math.max(sum, pairs[0][foe.index][unit.index]?.rows[0]?.mean || 0), 0) + 1;
    // 头一个之后的次序：威胁（打得最重的那下或一次治疗）× 我方打得动的程度，都不随残血变——随残血换次序会让「对面掉血」反而更差。
    const threat = foe => Math.max(worth(foe), ...foe.kit.heals.map(heal => (heal.group ? foes.reduce((sum, mate) => sum + heal.full[mate.index], 0) : Math.max(0, ...foes.map(mate => heal.full[mate.index]))) / heal.turns));
    const open = foe => own.reduce((sum, unit) => sum + (pairs[0][unit.index][foe.index]?.rows[0]?.mean || 0), 0) / foe.hpMax;
    const byIndex = foes.slice().sort((x, y) => threat(y) * open(y) - threat(x) * open(x)).map(unit => unit.index);
    // 多人只试前两名，按不随血变的次序取（候选集合随血变会让读数跳：对面一掉血就把我方原本最好的次序挤掉）。
    const firsts = byIndex.slice(0, 2); // v0.7：不论几个对手，每边只试前两名当头一个（3v3 从 9 种配对降到 4 种；单价，12-02）
    return byIndex.length < 2 ? [byIndex] : firsts.map(first => [first, ...byIndex.filter(index => index !== first)]);
  }
  // 公共系数 ε 的点（标准差为单位），固定 10 个（v0.6～v0.6.1 是 14 个；v0.7 为单价减到 10，6 个会让 2v2 n=42 出 0.0028 的单调违反）；点之间按正态分位连直线。
  // v0.4～v0.5 按读数在变化大的那段对分加点：只差一点血的两个局面会在不同处加点，积分出来反而不单调（1v1 n=100 差 0.008），v0.6 改成固定点。
  const POINTS = [-2, -1.4, -0.9, -0.5, -0.15, 0.15, 0.5, 0.9, 1.4, 2], CENTER = 5;
  // 正态分位（Acklam 有理近似），夹在 ±5 以内（cdf 的近似误差约 1e-7）。
  function probit(value) {
    const p = clamp(value, 2.9e-7, 1 - 2.9e-7), low = 0.02425;
    const tail = q => (((((-0.007784894002430293 * q - 0.3223964580411365) * q - 2.400758277161838) * q - 2.549732539343734) * q + 4.374664141464968) * q + 2.938163982698783) /
      ((((0.007784695709041462 * q + 0.3224671290700398) * q + 2.445134137142996) * q + 3.754408661907416) * q + 1);
    if (p < low) return tail(Math.sqrt(-2 * Math.log(p)));
    if (p > 1 - low) return -tail(Math.sqrt(-2 * Math.log(1 - p)));
    const q = p - 0.5, r = q * q;
    return (((((-39.69683028665376 * r + 220.9460984245205) * r - 275.9285104469687) * r + 138.357751867269) * r - 30.66479806614716) * r + 2.506628277459239) * q /
      (((((-54.47609879822406 * r + 161.5858368580409) * r - 155.6989798598866) * r + 66.80131188771972) * r - 13.28068155288572) * r + 1);
  }
  const SLICES = 6;
  // 一串点（z 从小到大）上的把握 → 对 ε 的期望：点之间按正态分位连直线。
  function average(points, read, straight = false) {
    const values = points.map(point => read(point.out)), marks = straight ? null : values.map(probit);
    let sum = cdf(points[0].z) * values[0] + (1 - cdf(points[points.length - 1].z)) * values[values.length - 1];
    for (let at = 0; at + 1 < points.length; at += 1) {
      const from = values[at], to = values[at + 1], low = points[at].z, wide = points[at + 1].z - low;
      if (Math.abs(to - from) < 1e-9) { sum += (points[at + 1].mass - points[at].mass) * from; continue; }
      let before = points[at].mass;
      for (let step = 1; step <= SLICES; step += 1) {
        const edge = step === SLICES ? points[at + 1].mass : cdf(low + wide * step / SLICES), part = (step - 0.5) / SLICES;
        sum += (edge - before) * (straight ? from + (to - from) * part : cdf(marks[at] + (marks[at + 1] - marks[at]) * part));
        before = edge;
      }
    }
    return sum;
  }
  // 读钟：side（team_player / team_enemy）一方的把握与分。
  function read(world, side = 'team_player', options = {}) {
    const { P } = modules();
    let resolution = null;
    try { resolution = P.evaluateBattleObjectivesCompact(world, world?.胜负条件 || {}, { round: num(world?.回合), roundCompleted: false }); } catch { resolution = null; }
    if (resolution?.terminal === true) {
      const value = resolution.winner === 'player' ? 1 : resolution.winner === 'enemy' ? 0 : 0.5, mine = side === 'team_player' ? value : 1 - value;
      const END = { ...DEFAULTS, ...(options.config || {}) }.END_WEIGHT, share = key => { const list = P.listUnits(world).filter(entry => entry.side === key && !P.isSummonUnit(entry.unit)); return list.length ? list.reduce((sum, entry) => { let line = 0; try { line = num(P.calculateNonlethalHpFloor(world, entry.unit, {})); } catch { line = 0; } return sum + (P.isBattleCapable(entry.unit) ? clamp((num(P.readHp(entry.unit)) - line) / Math.max(1, num(P.readHpMax(entry.unit))), 0, 1) : 0); }, 0) / list.length : 0; };
      const own = share('team_player'), foe = share('team_enemy');
      return Object.freeze({ version: VERSION, terminal: true, win: value, lose: 1 - value, draw: 0, score: mine, rank: mine + END * (side === 'team_player' ? value * own - (1 - value) * foe : (1 - value) * foe - value * own), rounds: 0, own, foe });
    }
    const ctx = prepare(world, options), { config } = ctx;
    // 两边各挑对自己最好的集火次序：我方在「对方挑完之后」里取最大。
    const mineOrders = focusOrders(ctx, 'team_player'), theirOrders = focusOrders(ctx, 'team_enemy');
    // 这一刻两边各还能挨几成。
    const left = key => { const list = ctx.units.filter(unit => unit.side === key && !unit.summon), total = Math.max(1, ctx.all[key].length); return list.reduce((sum, unit) => sum + clamp((unit.hp - unit.floor + unit.extra) / unit.hpMax, 0, 2), 0) / total; };
    const nowGap = left('team_player') - left('team_enemy');
    const measure = focus => {
      const out = new Array(POINTS.length);
      for (let at = CENTER; at < POINTS.length; at += 1) out[at] = at > CENTER && out[at - 1].win > 1 - 1e-7 ? out[at - 1] : run(ctx, POINTS[at] * config.EPS, null, focus);
      for (let at = CENTER - 1; at >= 0; at -= 1) out[at] = out[at + 1].lose > 1 - 1e-7 ? out[at + 1] : run(ctx, POINTS[at] * config.EPS, null, focus);
      const points = POINTS.map((z, at) => ({ z, mass: cdf(z), out: out[at] }));
      const win = average(points, item => item.win), lose = average(points, item => item.lose), draw = Math.max(0, 1 - win - lose), rounds = average(points, item => item.rounds, true), own = average(points, item => item.own.team_player, true), foe = average(points, item => item.own.team_enemy, true);
      const value = win + 0.5 * draw;
      // 双方比的是同一个数（零和）：把握 + 很小的一份家底之差（这一刻两边各还剩几成，随血单调；把握一样时按它分高下）。
      return { win, lose, draw, rounds, own, foe, value, both: value + config.END_WEIGHT * nowGap };
    };
    let best = null;
    for (const mine of mineOrders) {
      let worst = null;
      for (const theirs of theirOrders) { const out = measure({ team_player: mine, team_enemy: theirs }); if (options.matrix) options.matrix.push([mine.join(''), theirs.join(''), +out.value.toFixed(5), +out.win.toFixed(4), +out.lose.toFixed(4), +out.draw.toFixed(4)]); if (!worst || out.both < worst.both) worst = out; }
      if (!best || worst.both > best.both) best = worst;
    }
    const { win, lose, draw, rounds, own, foe } = best;
    const value = win + 0.5 * draw, mine = side === 'team_player' ? value : 1 - value;
    // 把握饱和（雷点 19）：始终加一小份「战后家底之差」，把握一样时按它分高下。
    return Object.freeze({ version: VERSION, terminal: false, win, lose, draw, rounds, own, foe, score: mine, rank: side === 'team_player' ? best.both : 1 - best.both });
  }
  const household = (world, options = {}) => prepare(world, options);
  const trace = (world, rounds = 3, options = {}) => { const ctx = prepare(world, { ...options, config: { ...(options.config || {}), HORIZON: rounds } }), rows = []; run(ctx, 0, rows, options.focus || { team_player: focusOrders(ctx, 'team_player')[0], team_enemy: focusOrders(ctx, 'team_enemy')[0] }); return { units: ctx.units, rows, modes: rows.modes }; };

  root.__LWCS_BATTLE_CLOCK__ = Object.freeze({ version: VERSION, defaults: DEFAULTS, read, household, trace });
})();
