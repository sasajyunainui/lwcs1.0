/* 角色领域：总览 · 档案 · 成长 · 关系 · 身份 · 权限 · 目录（私密档案不在导航中，见 canOpenPrivateArchive 注释） */
(() => {
  const WOUND_PARTS = ['头部', '躯干', '左臂', '右臂', '左腿', '右腿'];
  const avatarBlock = (c, go = '') => {
    const src = c.avatarSrc(c.name);
    return `<div class="ava"><span class="ring1 oct"></span><span class="ring2 oct"></span>
      <div class="face-img oct${go ? ' door' : ''}"${go ? ` data-go="${go}" role="link" tabindex="0" data-hint="外貌与档案"` : ''}>${src ? `<img src="${c.esc(src)}" alt="${c.esc(c.name)}头像">` : `<span class="mono">${c.esc(c.name.slice(1, 2) || c.name[0])}</span>`}</div>
      <label class="upload" title="上传头像"><i class="fa-solid fa-camera"></i><input type="file" accept="image/*" class="ava-file" data-name="${c.esc(c.name)}" aria-label="上传${c.esc(c.name)}的头像"></label></div>`;
  };
  const growthOf = c => {
    // 本级起点与下一级所需魂力：原项目运行时 getCharacterBaseSoulPowerRequirementAtLevel（MVU_Skill_Runtime.js），所有角色同一算法
    const f = c.rt('getCharacterBaseSoulPowerRequirementAtLevel'); if (typeof f !== 'function') return null;
    const lv = c.num(c.st.等级), start = c.num(f(c.ch, lv)), end = c.num(f(c.ch, lv + 1));
    return end > start ? { start, end, need: Math.max(0, end - c.num(c.st.魂力上限)) } : null;
  };
  // 手动改等级：等级由魂力上限自动突破得出（运行时每次结算都按魂力上限补突破），只改等级会被冲回去。
  // 所以改成 N 级时同一次写回把魂力上限设为 N 级门槛 + 魂环魂骨加成（当前魂力超出新上限的截掉）；
  // 可改范围 = 魂环等级底线 ~ 魂环数封顶（再低会被底线拉回，再高没有对应魂环）
  const levelRange = c => {
    const floor = c.rt('读取真实魂环等级底线_V1'), cap = c.rt('getCharacterSoulRingLevelCap');
    return { min: typeof floor === 'function' ? Math.max(0, c.num(floor(c.ch))) : 0, ...(typeof cap === 'function' ? { max: c.num(cap(c.ch)) } : {}) };
  };
  document.addEventListener('cockpit:edited', e => {
    const p = e.detail.path; if (p.length !== 4 || p[0] !== 'char' || p[2] !== '属性' || p[3] !== '等级') return;
    const c = window.COCKPIT.ctx?.(), ch = c?.S.char?.[p[1]]; if (!ch) return;
    const req = c.rt('getCharacterBaseSoulPowerRequirementAtLevel'), bonus = c.rt('getCharacterCurrentRingAndBoneSoulPowerBonus_ACU');
    if (typeof req !== 'function') return;
    const max = Math.floor(c.num(req(ch, e.detail.value)) + (typeof bonus === 'function' ? c.num(bonus(ch)) : 0));
    e.detail.extra.push({ path: ['char', p[1], '属性', '魂力上限'], value: max });
    if (c.num(ch.属性?.魂力) > max) e.detail.extra.push({ path: ['char', p[1], '属性', '魂力'], value: max });
  });
  const relationList = c => c.entries(c.ch.社交?.关系).map(([name, r]) => ({ name, ...r, aff: c.num(r.好感度) })).sort((a, b) => b.aff - a.aff);
  const where = c => String(c.ch.状态?.位置 || '').replace(/^斗罗大陆-/, '').replace(/-/g, ' · ');
  // 位置能否识别：内置地点库（目标路径整段相等）或存档地点树里有这一层；日常行动预演依赖它
  const placeKnown = c => {
    const p = c.loc.segs(c.ch.状态?.位置); if (!p.length) return false;
    const lib = Object.values(c.library('location')?.地点 || {}).some(e => { const t = Object.values(e.目标路径 || {}).filter((x, i) => !(i === 0 && c.loc.roots.has(x))); return t.length === p.length && t.every((x, i) => x === p[i]); });
    return lib || !!p.reduce((o, k, i) => o && (i ? o.子节点?.[k] : o[k]), c.loc.top());
  };
  // 图标块：图标 + 大字 + 小注；值为空时整块转灰
  const tile = (c, icon, label, value, tint = '', dim = false, extra = '') => `<div class="tile ${dim ? 'dim' : ''} ${extra}">${c.sock(icon, tint)}<b title="${c.esc(value)}">${c.esc(value)}</b><small>${c.esc(label)}</small></div>`;
  // 环形刻度：本级起点 → 下一级所需魂力；没有实测需求时只画满圈刻度
  const realmDial = (c, g) => {
    const lv = c.num(c.st.等级), R = 52, L = 2 * Math.PI * R * .75;
    const pct = g ? Math.max(0, Math.min(1, (c.num(c.st.魂力上限) - g.start) / (g.end - g.start))) : 0;
    return `<div class="dial" title="${g ? `魂力上限 ${c.fmt(c.st.魂力上限)} / 晋级需 ${c.fmt(g.end)}` : ''}"><svg viewBox="0 0 120 120" aria-hidden="true"><defs><linearGradient id="dialGrad" x1="0" x2="1"><stop offset="0" stop-color="#5aaeff"/><stop offset="1" stop-color="#1460e3"/></linearGradient></defs>
      <g transform="rotate(135 60 60)"><circle class="track" cx="60" cy="60" r="${R}" stroke-dasharray="${L} 999"/><circle class="ticks" cx="60" cy="60" r="${R}" stroke-dasharray="1 7.5" style="stroke-dasharray:1 ${(L / 30 - 1).toFixed(2)};clip-path:none"/>
      <circle class="arc" cx="60" cy="60" r="${R}" stroke-dasharray="${L} 999" style="stroke-dashoffset:${L}" data-off="${(L * (1 - Math.max(pct, .05))).toFixed(1)}"/></g></svg>
      <div class="core"><small>当前</small><span class="lv">${lv}</span><b>${g ? (g.need ? `还需 ${c.fmt(g.need)}` : '可晋级') : '—'}</b><small>→ ${lv + 1} 级</small></div></div>`;
  };

  const ringHint = (c, s) => {
    const lv = c.num(c.st.等级), next = Array.from({ length: Math.max(0, 9 - s.rings.length) }, (_, k) => s.rings.length + k + 1);
    const open = next.filter(n => lv >= n * 10).length, locked = next.find(n => lv < n * 10);
    return open ? `<span class="nx ok">可附 ${open} 环</span>` : locked ? `<span class="nx">${locked * 10} 级开第 ${locked} 环</span>` : '';
  };
  // 武魂投影台：上方魂环舞台（引擎原样：平时同心叠环，悬停变 3D 魂环塔，塔里扫到哪一圈就浮出那一环的魂技卡），
  // 下方椭圆台座 + 银色铭牌。不用方框卡片。data-float 让魂技卡出现在外侧：左台往左、右台往右，不遮挡魂环塔。
  const soulPlate = (label, name, sub, go = '') => `<div class="soul-plate${go ? ' door' : ''}" ${go}><small>${label}</small><strong>${name}</strong>${sub ? `<div class="sp-sub">${sub}</div>` : ''}</div>`;
  const soulCard = (c, s, i) => {
    const keyOf = r => { const sk = r.skills[0], sp = s.spirits.find(x => x.rings.includes(r)); return !sk ? '' : sp ? `${s.slot}/${sp.slot}/${r.slot}/${sk.slot}` : r.independent ? `${s.slot}/${r.slot}/${sk.slot}` : ''; };
    const sub = `${!c.blank(s.系别) ? `<span class="sys">${c.esc(s.系别)}</span>` : ''}${s.rings.length ? `<em>${s.rings.length} 环</em>` : ringHint(c, s).includes('nx ok') ? '' : '<em>未附环</em>'}${ringHint(c, s)}`;
    const ringAttrs = r => { const key = keyOf(r); return key ? `data-inspect="sk:${c.esc(key)}"` : ''; };
    return `<div class="soul-card" data-scan data-float="${i % 2 ? 'r' : 'l'}">
      <div class="soul-stage">${s.rings.length ? c.ringStage(s.rings, ringAttrs) : '<div class="soul-empty"><i></i><span>尚未附环</span></div>'}</div>
      ${soulPlate(`${['第一', '第二', '第三', '第四'][i] || ''}武魂`, c.esc(s.表象名称), sub, `data-go="page-ability/martial" data-go-set="soul=${i}" role="link" tabindex="0" title="查看${c.esc(s.表象名称)}的武魂详情"`)}
    </div>`;
  };
  const SOUL_NO = ['一', '二', '三', '四'];
  const soulRows = c => {
    const rows = c.souls.map((s, i) => {
      const keyOf = r => { const sk = r.skills[0], sp = s.spirits.find(x => x.rings.includes(r)); return !sk ? '' : sp ? `${s.slot}/${sp.slot}/${r.slot}/${sk.slot}` : r.independent ? `${s.slot}/${r.slot}/${sk.slot}` : ''; };
      return `<div class="srow"><span class="srow-no" aria-hidden="true">${SOUL_NO[i] || i + 1}</span>
        <button type="button" class="srow-name" data-go="page-ability/martial" data-go-set="soul=${i}" title="查看${c.esc(s.表象名称)}的武魂详情"><strong>${c.esc(s.表象名称)}</strong>${c.blank(s.系别) ? '' : `<span class="sys">${c.esc(s.系别)}</span>`}</button>
        ${s.rings.length ? c.ringPicks(s.rings, r => { const key = keyOf(r); return key ? `data-inspect="sk:${c.esc(key)}"` : ''; }) : '<span class="srow-none">—</span>'}</div>`;
    });
    const bl = c.ch.血脉之力 || {}, blRings = c.entries(bl).filter(([k, v]) => /魂环/.test(k) && v && typeof v === 'object').map(([, v]) => v);
    if (!c.blank(bl.血脉) && blRings.length) rows.push(`<div class="srow blood"><span class="srow-no" aria-hidden="true">血</span><div class="srow-name"><strong>${c.esc(bl.血脉)}</strong><span class="sys">血脉</span></div>${c.ringPicks(blRings, () => 'aria-disabled="true" tabindex="-1"')}</div>`);
    return `<section class="soul-rows" aria-label="武魂">${rows.join('')}</section>`;
  };
  const bloodCard = c => {
    const bl = c.ch.血脉之力 || {}, rings = c.entries(bl).filter(([k, v]) => /魂环/.test(k) && v && typeof v === 'object').map(([, v]) => v);
    if (c.blank(bl.血脉) || !rings.length) return '';
    return `<div class="soul-card blood"><div class="soul-stage">${c.ringStage(rings)}</div>${soulPlate('血脉', c.esc(bl.血脉), `<em>${rings.length} 环</em>`)}</div>`;
  };
  const genderMark = g => g === '女' ? '♀' : g === '男' ? '♂' : '';
  // 行动时长：1 tick = 10 分钟；结束时刻跨日时标「次日」
  const endAt = (c, min) => {
    const t = c.num(c.S.world?.时间?.tick), e = t + min / 10, days = Math.floor(e / 144) - Math.floor(t / 144);
    return `${days ? (days === 1 ? '次日 ' : `${days} 日后 `) : ''}${c.tickDate(e).slice(-5)}`;
  };
  window.COCKPIT.endAt = endAt;
  const status = c => {
    const st = c.st, g = growthOf(c);
    const wounds = c.entries(c.ch.状态?.受伤部位), arts = c.entries(c.ch.功法), core = c.ch.魂核?.核心 || {};
    // 新增伤势：原地展开一行表单（部位 / 程度 / 描述），保存写入 状态.受伤部位.<部位>
    // 记录伤势：部位点选常见部位（「其他」才出输入框），程度三档分段；受伤部位在 MVU 里是自由键，所以保留自定义
    const woundForm = c.state.ui.woundForm ? `<div class="wound-form" data-deg="轻">
        <div class="wf-row"><span class="wf-l">部位</span><div class="wf-chips">${[...WOUND_PARTS, '其他'].map(p => `<button type="button" class="dz-chip" data-wf-part="${p}" aria-pressed="false">${p}</button>`).join('')}</div><input data-wf="part" placeholder="部位名称" hidden></div>
        <div class="wf-row"><span class="wf-l">程度</span><div class="wf-seg" role="group">${['轻', '中', '重', '断肢'].map(d => `<button type="button" class="${d === '轻' ? 'on' : ''} d${d}" data-wf-deg="${d}" aria-pressed="${d === '轻'}">${d}</button>`).join('')}</div><input data-wf="desc" placeholder="描述"></div>
        <div class="wf-row end"><button class="key-s" type="button" data-wound-cancel>取消</button><button class="key-s on" type="button" data-wound-save>保存</button></div>
      </div>` : '';
    const fact = (icon, label, value, dim, title = '') => `<div class="fact ${dim ? 'dim' : ''}" ${title ? `title="${c.esc(title)}"` : ''}><i class="fa-solid fa-${icon}"></i><span>${label}</span><b>${c.esc(value)}</b></div>`;
    return {
      tag: 'CORE · STATUS',
      core: `<div class="pad home-core">${window.COCKPIT.battleActive?.() ? `<div class="banner battle-back"><i class="fa-solid fa-khanda"></i><div><strong>战斗进行中</strong></div><button class="key-s" type="button" data-act='{"name":"battle"}'>返回战斗</button></div>` : ''}
        <div class="home-top">
        <div class="id-row">${avatarBlock(c, 'page-archive/profile')}
          <div class="who">
            <div class="name-line"><h1 class="name door" data-go="page-archive/directory" role="link" tabindex="0" data-hint="角色目录"${(pk => pk ? ` data-longpress="${c.esc(pk)}" data-longpress-delay="600"` : '')(window.COCKPIT.privateArchiveKey?.())}>${c.esc(c.name)}</h1>${genderMark(st.性别) || c.num(st.年龄) ? `<span class="gender ${st.性别 === '女' ? 'f' : st.性别 === '男' ? 'm' : ''}" title="${c.esc(st.性别 || '')} · ${c.num(st.年龄)} 岁">${genderMark(st.性别)}<b>${c.ed(c.num(st.年龄) || '?', c.P('属性', '年龄'), { kind: 'number', integer: true, min: 0, raw: c.num(st.年龄) })}</b><small>岁</small></span>` : ''}</div>
            <div class="title-line"><span class="nw">Lv.${c.ed(c.num(st.等级), c.P('属性', '等级'), { kind: 'number', integer: true, ...levelRange(c), raw: c.num(st.等级) })} ${c.esc(c.rankTitle(st.等级))}</span> · <span class="nw">${c.ed(st.精神境界 || '灵元境', c.P('属性', '精神境界'), { kind: 'enum', options: ['灵元境', '灵通境', '灵海境', '灵渊境', '灵域境', '神元境'] })}</span></div>
            <div class="plaques"><span class="plq door${c.blank(c.ch.社交?.主身份) ? ' dim' : ''}" data-go="page-archive/identity" role="link" tabindex="0" data-hint="身份与势力">${c.esc(c.blank(c.ch.社交?.主身份) ? '身份未记录' : c.ch.社交.主身份)}</span>${(rl => `<span class="rel-stack door" data-go="page-archive/relations" role="link" tabindex="0" data-hint="${rl.length ? `关系：${c.esc(rl.slice(0, 3).map(r => r.name).join('、'))}${rl.length > 3 ? ' 等' : ''}` : '关系'}">${rl.slice(0, 3).map(r => c.miniAva(r.name)).join('')}<b>关系 ${rl.length}</b></span>`)(relationList(c))}${st.邪魂师 ? '<span class="plq" style="--pc:#ff4d6a">邪魂师</span>' : ''}</div>
          </div>
        </div>
        <div class="meters">
          <div class="meter">${c.sock('heart', 'hp')}<div class="lb">生命 ${c.ed(null, c.P('属性', 'HP'), { kind: 'number', integer: true, min: 0, max: c.num(st.HP上限), raw: c.num(st.HP), html: c.count(st.HP) })}<span class="num">/ ${c.fmt(st.HP上限)}</span></div>${c.bar('hp', st.HP, st.HP上限)}</div>
          <div class="meter">${c.sock('fire-flame-curved', 'sp')}<div class="lb">魂力 ${c.ed(null, c.P('属性', '魂力'), { kind: 'number', integer: true, min: 0, max: c.num(st.魂力上限), raw: c.num(st.魂力), html: c.count(st.魂力) })}<span class="num">/ ${c.fmt(st.魂力上限)}</span></div>${c.bar('sp', st.魂力, st.魂力上限)}</div>
          <div class="meter">${c.sock('brain', 'mp')}<div class="lb">精神 ${c.ed(null, c.P('属性', '精神力'), { kind: 'number', integer: true, min: 0, max: c.num(st.精神力上限), raw: c.num(st.精神力), html: c.count(st.精神力) })}<span class="num">/ ${c.fmt(st.精神力上限)}</span></div>${c.bar('mp', st.精神力, st.精神力上限)}</div>
          <div class="meter">${c.sock('person-running', 'vp')}<div class="lb">体力 ${c.ed(null, c.P('属性', '体力'), { kind: 'number', integer: true, min: 0, max: c.num(st.体力上限), raw: c.num(st.体力), html: c.count(st.体力) })}<span class="num">/ ${c.fmt(st.体力上限)}</span></div>${c.bar('vp', st.体力, st.体力上限)}</div>
        </div>
        </div>
        <section class="soul-deck" aria-label="武魂与魂环">${c.souls.map((s, i) => soulCard(c, s, i)).join('')}${bloodCard(c)}</section>
        ${soulRows(c)}
        ${wounds.length
          ? `<div class="sec wound-sec"><div class="strip" style="color:#a3301f;background:linear-gradient(90deg,rgba(230,60,40,.16),transparent 70%);box-shadow:inset 2px 0 0 #d6452a"><i class="fa-solid fa-kit-medical"></i><span>伤势 ${wounds.length} 处</span><button class="key-s" type="button" style="margin-left:auto" data-wound-add><i class="fa-solid fa-plus"></i> 记录</button></div>
             <div class="list">${wounds.map(([part, w]) => `<div class="row" style="cursor:default"><span class="chip">${c.ed(w.程度 || '轻', c.P('状态', '受伤部位', part, '程度'), { kind: 'enum', options: ['轻', '中', '重', '断肢'] })}</span><div><strong>${c.ed(part, c.P('状态', '受伤部位', part), { renameKey: true })}</strong><small>${c.ed(w.描述 || '未描述', c.P('状态', '受伤部位', part, '描述'), { raw: w.描述 || '' })}</small></div><button class="key-s danger" type="button" data-del-path="${c.esc(JSON.stringify(c.P('状态', '受伤部位', part)))}"><i class="fa-solid fa-trash"></i></button></div>`).join('')}</div>${woundForm}</div>`
          : `<div class="strip wound-sec"><i class="fa-solid fa-shield-heart"></i><span>身体无伤 · 气息平稳</span><button class="key-s" type="button" style="margin-left:auto" data-wound-add><i class="fa-solid fa-plus"></i> 记录伤势</button></div>${woundForm}`}
      </div>`,
      left: `<div class="pad">
        ${c.head('arrow-trend-up', '修为', 'Cultivation', 'gd')}
        <div class="door" data-go="page-archive/growth" role="link" tabindex="0" title="查看属性构成与成长">${realmDial(c, g)}</div>
        <div class="attrs compact">${[['hand-fist', '力量', st.力量, st.训练加成?.力量], ['shield-halved', '防御', st.防御, st.训练加成?.防御], ['feather-pointed', '敏捷', st.敏捷, st.训练加成?.敏捷]].map(([ic, l, v, t]) => `<div class="attr">${c.sock(ic)}<span>${l}</span><b>${c.ed(null, c.P('属性', l), { kind: 'number', integer: true, min: 0, raw: c.num(v), html: c.count(v) })}</b><em data-hint="训练加成"><i class="fa-solid fa-dumbbell" aria-label="训练加成"></i>+${c.ed(c.fmt(t || 0), c.P('属性', '训练加成', l), { kind: 'number', integer: true, min: 0, raw: c.num(t) })}</em></div>`).join('')}</div>
        <div class="facts door" data-go="page-archive/growth" role="link" tabindex="0" title="查看成长">
          ${fact('atom', '魂核', c.num(core.数量) ? `${c.fmt(core.数量)} 枚` : '未凝聚', !c.num(core.数量) && !c.num(core.进度), c.num(core.进度) ? `凝聚进度 ${c.fmt(core.进度)}%` : '')}
          ${fact('scroll', '功法', arts.length ? (arts.length > 1 ? `${arts[0][0]} 等 ${arts.length} 部` : arts[0][0]) : '未修习', !arts.length)}
          ${c.num(st.等级惩罚) ? `<div class="fact bad"><i class="fa-solid fa-triangle-exclamation"></i><span>等级惩罚</span><b>-${c.fmt(st.等级惩罚)}</b></div>` : ''}
        </div>
      </div>`,
      right: `<div class="pad">
        ${c.head('gear', '日常行动', 'Routine')}
        <div class="opts" data-pick-group>
          ${[['mug-hot', '休整', '静息调养'], ['bed', '睡眠', '安眠休养'], ['person-praying', '冥想', '凝神修行'], ['dumbbell', '训练', '锤炼身心']].map(([ic, t, s], i) => `<button class="opt ${i === 0 ? 'on' : ''}" type="button" data-pick aria-pressed="${i === 0}"><i class="fa-solid fa-${ic}"></i>${t}<small>${s}</small></button>`).join('')}
        </div>
        <div class="train-pick chips-row" data-pick-group hidden>${['力量', '防御', '敏捷', '体魄', '精神'].map((p, i) => `<button class="key-s${i ? '' : ' on'}" type="button" data-pick data-project="${p}" aria-pressed="${!i}">${p}</button>`).join('')}</div>
        ${(list => list.length ? `<div class="supply-pick chips-row" data-pick-group hidden>${[{ name: '', label: '不用奶瓶' }, ...list.map(x => ({ name: x.name, label: `${x.name} ×${c.fmt(x.count)}`, hint: `冥想时额外恢复魂力 ${c.fmt(x.amount)}，用掉一瓶` }))].map((x, i) => `<button class="key-s${i ? '' : ' on'}" type="button" data-pick data-supply="${c.esc(x.name)}" aria-pressed="${!i}"${x.hint ? ` data-hint="${c.esc(x.hint)}"` : ''}>${c.esc(x.label)}</button>`).join('')}</div>` : '')(c.isPlayer ? window.COCKPIT.preview('meditationSupplies') || [] : [])}
        ${(m => `<div class="plan" data-dur-box>
          <div class="dur"><button type="button" data-dur="-10" aria-label="减少十分钟">−</button><output data-min="${m}"><input type="number" inputmode="numeric" data-dur-input min="10" max="1440" step="10" value="${m}" aria-label="行动时长（分钟）"><span>分钟</span></output><button type="button" data-dur="10" aria-label="增加十分钟">＋</button></div>
          <div class="plan-end"><i class="fa-regular fa-clock"></i><span>结束于</span><b data-dur-end>${endAt(c, m)}</b></div>
        </div>`)(Math.max(10, Math.min(1440, c.num(c.state.ui.routineMin) || 60)))}
        ${(nar => nar ? `<div class="warn"><i class="fa-solid fa-triangle-exclamation"></i><span>上一项行动已结算，叙事未完成</span></div><button class="cta" type="button" data-hint="只补写叙事，不会再次结算行动收益" data-act="${c.esc(JSON.stringify({ name: 'routine', op: 'retry', receiptId: nar.receiptId }))}"><i class="fa-solid fa-rotate-right"></i>重试叙事</button>` : '')(c.isPlayer ? window.COCKPIT.preview('routineNarration') : null)}
        ${c.isPlayer && window.COCKPIT.preview('routineNarration') ? '' : placeKnown(c) || c.rt('__LWCS_ERA_RUNTIME_INTEGRATION_V1__') ? `<button class="cta" type="button" data-routine data-hint="按所选行动与时长预演体力、魂力等变化后结算"><i class="fa-solid fa-play"></i>开始行动</button>`
          : `<div class="warn"><i class="fa-solid fa-triangle-exclamation"></i><span>当前位置「${c.esc(where(c))}」未能识别，暂时无法预演行动效果。</span></div>
        <button class="cta" type="button" disabled><i class="fa-solid fa-lock"></i>暂不可行动</button>`}
      </div>`,
    };
  };

  // 颜色词 → 色块；匹配顺序由具体到笼统
  const COLOR_WORDS = [['天蓝', '#66c6ff'], ['冰蓝', '#a8e4ff'], ['湛蓝', '#2f86e0'], ['深蓝', '#24439a'], ['蓝', '#3d7bd8'], ['灰白', '#d2d4d8'], ['银', '#c3cad4'], ['白', '#f4f4f2'], ['灰', '#8c8f96'], ['暗褐', '#4e3426'], ['褐', '#6b4630'], ['棕', '#7a4e2d'], ['金', '#e3bd57'], ['黄', '#e8cf5a'], ['橙', '#e8873a'], ['红', '#c8323a'], ['粉', '#f1a3bf'], ['紫', '#8a5cd6'], ['绿', '#3f9a5a'], ['青', '#2bb3b3'], ['黑', '#1f2026']];
  const colorOf = t => (COLOR_WORDS.find(([w]) => String(t || '').includes(w)) || [])[1];
  const swatchPlq = (c, label, v, p) => c.blank(v) && !p ? '' : `<span class="plq steel swatch" title="${label}">${colorOf(v) ? `<i style="background:${colorOf(v)}"></i>` : ''}${label} · ${p ? c.ed(c.blank(v) ? '未记录' : v, p, { raw: c.blank(v) ? '' : v }) : c.esc(v)}</span>`;
  const heightRuler = (c, v, p) => {
    const cm = parseFloat(String(v || '').replace(/[^\d.]/g, ''));
    if (!Number.isFinite(cm) || cm < 50 || cm > 250) return c.blank(v) && !p ? '' : `<span class="lbl">身高 · ${p ? c.ed(c.blank(v) ? '未记录' : v, p, { raw: c.blank(v) ? '' : v }) : c.esc(v)}</span>`;
    const pct = Math.max(0, Math.min(100, (cm - 100) / 100 * 100));
    return `<div class="ruler" title="身高 ${cm}cm"><div class="scale"></div><span class="mark" style="left:${pct}%">${p ? c.ed(v, p) : `${cm}cm`}</span><small style="left:0">100</small><small style="left:50%;translate:-50% 0">150</small><small style="right:0">200</small></div>`;
  };
  // 档案：左翼身份牌（一张牌，不是一列方框）；中屏两栏——外貌（色块 · 身高尺 · 穿搭）/ 长相与性格叙述；
  // 右翼只在有内置立绘时展开，没有立绘就折成侧轨，只留上传头像入口（不做大块占位）
  const idRow = (c, icon, label, value, tint = '') => `<div class="idr ${tint}"><i class="fa-solid fa-${icon}"></i><span>${label}</span><b title="${c.esc(value)}">${c.esc(value)}</b></div>`;
  const profile = c => {
    const a = c.ch.外貌 || {}, w = c.ch.穿搭 || {}, st = c.st, standing = c.standingSrc(c.name);
    const alive = c.ch.状态?.存活 !== false;
    const upload = `<input type="file" accept="image/*" class="ava-file" data-name="${c.esc(c.name)}" aria-label="上传${c.esc(c.name)}的头像">`;
    const wear = [['shirt', '上装', w.上装], ['socks', '下装', w.下装], ['shoe-prints', '鞋子', w.鞋子]];
    return {
      tag: 'CORE · PROFILE', wide: standing ? '' : 'r',
      core: `<div class="pad">
        ${c.head('id-card', c.name, 'Profile', 'gd')}
        <div class="dossier">
          <div class="dossier-col">
            <div class="plaques">
              ${swatchPlq(c, '发色', a.发色, c.P('外貌', '发色'))}${swatchPlq(c, '瞳色', a.瞳色, c.P('外貌', '瞳色'))}
              <span class="plq steel">发型 · ${c.ed(c.blank(a.发型) ? '未记录' : a.发型, c.P('外貌', '发型'), { raw: c.blank(a.发型) ? '' : a.发型 })}</span><span class="plq steel">体型 · ${c.ed(c.blank(a.体型) ? '未记录' : a.体型, c.P('外貌', '体型'), { raw: c.blank(a.体型) ? '' : a.体型 })}</span>
              ${(a.特殊特征 || []).map((t, i) => `<span class="plq gold">${c.ed(t, c.P('外貌', '特殊特征', i), { raw: t })}<button class="plq-x" type="button" data-del-path="${c.esc(JSON.stringify(c.P('外貌', '特殊特征', i)))}" aria-label="删除特征"><i class="fa-solid fa-xmark"></i></button></span>`).join('')}<button class="plq gold add" type="button" data-add-feature aria-label="添加特殊特征"><i class="fa-solid fa-plus"></i></button>
            </div>
            ${heightRuler(c, a.身高, c.P('外貌', '身高'))}
            ${wear.length ? `<section class="sec"><h3>穿搭<span class="en">Outfit</span></h3><div class="wear">${wear.map(([ic, l, v]) => `<div class="wear-row">${c.sock(ic)}<small>${l}</small><b>${c.ed(v, c.P('穿搭', l))}</b></div>`).join('')}</div><p class="prose">${c.ed(c.blank(w.描述) ? '未记录整体描述' : w.描述, c.P('穿搭', '描述'), { kind: 'text', raw: c.blank(w.描述) ? '' : w.描述 })}</p></section>` : ''}
          </div>
          <div class="dossier-col">
            <section class="sec"><h3>长相<span class="en">Looks</span></h3><p class="narr">${c.ed(c.blank(a.长相描述) ? '未记录' : a.长相描述, c.P('外貌', '长相描述'), { kind: 'text', raw: c.blank(a.长相描述) ? '' : a.长相描述 })}</p></section>
            <section class="sec"><h3>性格<span class="en">Temper</span></h3><p class="narr">${c.ed(c.blank(c.ch.性格) ? '未记录' : c.ch.性格, c.P('性格'), { kind: 'text', raw: c.blank(c.ch.性格) ? '' : c.ch.性格 })}</p></section>
          </div>
        </div></div>`,
      left: `<div class="pad">
        ${c.head('user', '基础信息', 'Basic')}
        <div class="id-photo">${avatarBlock(c)}</div>
        <div class="idcard">
          <div class="idr"><i class="fa-solid fa-cake-candles"></i><span>生辰</span><b>${c.ed(c.blank(st.生日) ? '未记录' : st.生日, c.P('属性', '生日'), { raw: c.blank(st.生日) ? '' : st.生日 })} · ${c.ed(c.num(st.年龄), c.P('属性', '年龄'), { kind: 'number', integer: true, min: 0, raw: c.num(st.年龄) })} 岁</b></div>
          <div class="idr"><i class="fa-solid fa-${st.性别 === '女' ? 'venus' : st.性别 === '男' ? 'mars' : 'genderless'}"></i><span>性别</span><b>${c.ed(st.性别 || '未记录', c.P('属性', '性别'), { kind: 'enum', options: ['男', '女'] })}</b></div>
          ${(f => `<div class="idr door${st.邪魂师 ? ' bad' : ''}" data-go="page-archive/identity" role="link" tabindex="0" data-hint="身份与势力"><i class="fa-solid fa-${st.邪魂师 ? 'skull' : 'flag'}"></i><span>阵营</span><b>${c.esc(f ? f + (st.邪魂师 ? ' · 邪魂师' : '') : st.邪魂师 ? '邪魂师' : '无所属')}</b></div>`)(Object.keys(c.ch.社交?.势力 || {})[0] || '')}
          <div class="idr"><i class="fa-solid fa-location-dot"></i><span>所在</span><b>${c.ed(c.ch.状态?.位置 || '', c.P('状态', '位置'))}</b></div>
          ${alive ? '' : idRow(c, 'cross', '状态', `已故 · ${c.ch.状态?.死亡类型 || ''}${c.num(c.ch.状态?.死亡tick) >= 0 ? ' · ' + c.tickDate(c.ch.状态.死亡tick) : ''}`, 'bad')}
        </div>
      </div>`,
      right: standing ? `<div class="pad standing-pad">
        <div class="standing"><img src="${c.esc(standing)}" alt="${c.esc(c.name)}立绘"></div>
        <label class="key-s upload-s"><i class="fa-solid fa-camera"></i> 更换头像${upload}</label>
      </div>` : '',
      faces: { r: '立绘' },
      railR: `<div class="rail" title="该角色没有内置立绘">${c.sock('image')}<small>暂无立绘</small></div>`,
    };
  };

  // 六维雷达：按六项中的最大值归一；训练所得画成内层绿色虚线
  const radar = (c, six, peak) => {
    const R = 70, cx = 100, cy = 92, pt = (i, r) => { const a = -Math.PI / 2 + i * Math.PI / 3; return [cx + Math.cos(a) * r, cy + Math.sin(a) * r]; };
    const poly = vals => vals.map((v, i) => pt(i, R * Math.max(.04, Math.min(1, v / peak))).map(n => n.toFixed(1)).join(',')).join(' ');
    const web = [.25, .5, .75, 1].map(k => `<polygon class="web" points="${[0, 1, 2, 3, 4, 5].map(i => pt(i, R * k).map(n => n.toFixed(1)).join(',')).join(' ')}"/>`).join('');
    const axes = [0, 1, 2, 3, 4, 5].map(i => { const [x, y] = pt(i, R); return `<line class="axis" x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}"/>`; }).join('');
    const labels = six.map(([, l, v], i) => { const [x, y] = pt(i, R + 16); return `<text x="${x.toFixed(1)}" y="${(y + 3).toFixed(1)}" text-anchor="middle">${c.esc(l.replace('上限', ''))}</text>`; }).join('');
    return `<svg class="radar" viewBox="0 0 200 190" role="img" aria-label="六维雷达">${web}${axes}<g class="shape"><polygon class="base" points="${poly(six.map(x => c.num(x[2])))}"/><polygon class="gain" points="${poly(six.map(x => c.num(x[3])))}"/></g>${labels}</svg>`;
  };
  // 成长：属性构成条（基础 / 训练所得），每项按自身数值归一，不同量纲不再挤在一张雷达图里；
  // 左翼战绩 + 魂灵塔两块数据牌；右翼交战对象
  const growth = c => {
    const st = c.st, tb = st.训练加成 || {}, hist = c.entries(c.ch.战斗历史), tower = c.ch.魂灵塔记录 || {}, five = tower.当前五折魂灵 || {};
    const six = [['hand-fist', '力量', st.力量, tb.力量], ['shield-halved', '防御', st.防御, tb.防御], ['feather-pointed', '敏捷', st.敏捷, tb.敏捷], ['person-running', '体力上限', st.体力上限, tb.体力上限], ['brain', '精神力上限', st.精神力上限, tb.精神力上限], ['fire-flame-curved', '魂力上限', st.魂力上限, tb.魂力上限]];
    const sum = k => hist.reduce((s, [, h]) => s + c.num(h[k]), 0);
    return {
      tag: 'CORE · GROWTH', wide: hist.length ? '' : 'r',
      railR: `<div class="rail">${c.sock('khanda')}<b>0</b><small>交战对象</small></div>`,
      core: `<div class="pad">
        ${c.head('chart-line', '属性构成', 'Attributes', 'gd', '<span class="legend"><i class="b"></i>基础<i class="t"></i>训练所得</span>')}
        <div class="compo">${six.map(([ic, l, v, t]) => {
          const val = c.num(v), tr = Math.min(val, c.num(t)), pct = val ? tr / val * 100 : 0;
          return `<div class="cp-row">${c.sock(ic)}<div class="cp-main">
            <div class="cp-top"><span>${l}</span><b>${c.count(v)}</b>${tr ? `<em>训练 +${c.fmt(tr)}<small>${pct.toFixed(1)}%</small></em>` : '<em class="none">未经训练</em>'}</div>
            <div class="cp-bar"><i class="base" style="width:${(100 - pct).toFixed(2)}%"></i><i class="train" style="width:${pct.toFixed(2)}%"></i></div>
          </div></div>`;
        }).join('')}</div>
      </div>`,
      left: `<div class="pad">
        ${c.head('khanda', '战绩', 'Record', '', c.hint('战斗结算后自动累计。'))}
        <div class="statline ${hist.length ? '' : 'dim'}">${[['总场次', '次数'], ['胜', '胜'], ['负', '负'], ['平', '平']].map(([l, k]) => `<div><b>${c.fmt(sum(k))}</b><small>${l}</small></div>`).join('')}</div>
        <div class="groove"></div>
        ${c.head('tower-observation', '魂灵塔', 'Tower')}
        <div class="statline ${c.num(tower.最高层) ? '' : 'dim'}" style="--n:2"><div><b>${c.ed(c.fmt(tower.最高层 || 0), c.P('魂灵塔记录', '最高层'), { kind: 'number', integer: true, min: 0, raw: c.num(tower.最高层) })}</b><small>最高通关层</small></div><div><b>${c.num(five.层数) ? c.fmt(five.层数) : '—'}</b><small>五折魂灵层</small></div></div>
        ${!c.blank(five.名称) ? `<div class="idcard">${idRow(c, 'ghost', '五折魂灵', `${five.名称} · ${c.fmt(five.年限)} 年${five.品质 ? ' · ' + five.品质 : ''}${five.已使用 ? '（已使用）' : ''}`)}</div>` : '<span class="lbl">尚未挑战魂灵塔</span>'}
      </div>`,
      right: `<div class="pad">${c.head('khanda', '交战对象', 'Opponents')}
        ${hist.length ? `<div class="list q-list">${hist.map(([who, h]) => `<div class="row" style="cursor:default">${c.miniAva(who)}<div><strong>${c.esc(who)}</strong><small>${c.fmt(h.次数)} 战 · 最近${c.esc(h.最近结果 || '—')}${h.最近tick ? ' · ' + c.tickDate(h.最近tick) : ''}</small></div><span class="end">${c.fmt(h.胜)}胜 ${c.fmt(h.负)}负 ${c.fmt(h.平)}平</span></div>`).join('')}</div>` : c.empty('khanda', '还没有交战对象')}
      </div>`,
    };
  };

  // 关系：左翼 = 已结识名单（按好感排序，双向好感并排），主屏 = 选中对象的关系档案，右翼 = 此地在场的人（含未结识）。
  // 同地按地点段比较（存档里同一处有的带「斗罗大陆-」根、有的不带）
  const locSegs = (c, p) => c.loc.segs(p).join('-');
  const locText = (c, p) => c.loc.segs(p).join(' · ') || '—';
  const sign = v => `${v >= 0 ? '+' : ''}${v}`;
  // 一个人的关系两端：mine = 我存档里对 TA 的记录，theirs = TA 存档里对我的记录（没有就是 null）
  const bondOf = (c, name) => {
    const o = c.S.char[name], mine = c.ch.社交?.关系?.[name] || null, theirs = o?.社交?.关系?.[c.name] || null;
    return { name, o, mine, theirs, aff: mine ? c.num(mine.好感度) : null, back: theirs ? c.num(theirs.好感度) : null };
  };
  // 武魂相关度 = 基础（模型填写，未补全时是提示文字）+ 好感加成（每 10 点好感 +1，最多 +20）；与运行时同一算法，运行时在就用运行时
  const syncOf = (c, r) => {
    const raw = Number(r?.武魂相关度基础), base = Number.isFinite(raw) ? Math.max(0, Math.min(100, Math.floor(raw))) : null;
    const bonus = Math.max(0, Math.min(20, Math.floor(Math.max(0, c.num(r?.好感度)) / 10)));
    const f = c.rt('计算武魂相关度总分'), total = typeof f === 'function' ? c.num(f(r)) : Math.min(100, (base ?? 0) + bonus);
    return { base, bonus, total };
  };
  // 双极好感槽：中线为 0，向右暖色、向左冷色；10 点一格
  const affGauge = (c, label, v, path) => `<div class="rd-gauge${v == null ? ' none' : v < 0 ? ' cold' : ''}">
      <small>${c.esc(label)}</small>
      <b>${v == null ? '—' : path ? c.ed(sign(c.fmt(v)), path, { kind: 'number', integer: true, min: -100, max: 100, raw: v }) : sign(c.fmt(v))}</b>
      <div class="rd-bi"${v == null ? ` data-hint="${c.esc(label)}：对方的关系记录里还没有这一条"` : ''}><i style="${v == null ? 'width:0' : v >= 0 ? `left:50%;width:${Math.min(50, v / 2)}%` : `right:50%;width:${Math.min(50, -v / 2)}%`}"></i></div>
    </div>`;

  const relations = c => {
    const list = relationList(c), here = locSegs(c, c.ch.状态?.位置);
    const present = here ? Object.keys(c.S.char).filter(n => n !== c.name && locSegs(c, c.S.char[n]?.状态?.位置) === here) : [];
    const known = new Set(list.map(r => r.name)), all = [...list.map(r => r.name), ...present.filter(n => !known.has(n))];
    const sel = all.includes(c.state.ui.relsel) ? c.state.ui.relsel : all[0];
    const on = n => n === sel ? ' on' : '';
    const row = r => {
      const b = bondOf(c, r.name);
      return `<button class="row rel-row${on(r.name)}" type="button" data-set="relsel=${c.esc(r.name)}" aria-current="${r.name === sel}">${c.miniAva(r.name)}<div><strong>${c.esc(r.name)}</strong><small title="${c.esc(r.关系 || '')}">${c.esc(r.关系 || '—')}</small></div>
        <span class="rel-pair" data-hint="你对 ${c.esc(r.name)}：${sign(c.fmt(b.aff))}　${c.esc(r.name)} 对你：${b.back == null ? '没有记录' : sign(c.fmt(b.back))}"><b class="${b.aff < 0 ? 'cold' : 'warm'}">${sign(c.fmt(b.aff))}</b><i class="fa-solid fa-arrow-right-arrow-left"></i><b class="${b.back == null ? 'nil' : b.back < 0 ? 'cold' : 'warm'}">${b.back == null ? '—' : sign(c.fmt(b.back))}</b></span></button>`;
    };
    const hereRow = n => {
      const r = c.ch.社交?.关系?.[n], o = c.S.char[n];
      return `<button class="row rel-row${on(n)}${r ? '' : ' stranger'}" type="button" data-set="relsel=${c.esc(n)}" data-face-after="0" aria-current="${n === sel}">${c.miniAva(n)}<div><strong>${c.esc(n)}</strong><small title="${c.esc(o?.社交?.主身份 || '')}">${c.esc(o?.社交?.主身份 || '—')}</small></div><span class="rel-tag${r ? '' : ' dim'}">${r ? '已结识' : '未结识'}</span></button>`;
    };
    return {
      tag: 'CORE · RELATIONS',
      left: `<div class="pad">${c.head('people-arrows', '关系', 'Relations', 'gd', list.length ? `<span class="legend rel-legend" data-hint="左：你对 TA 的好感　右：TA 对你的好感（-100 ~ 100）"><i class="fa-solid fa-arrow-right-arrow-left"></i>好感</span>` : '')}
        ${list.length ? `<div class="list q-list rel-list"><small class="list-cap">已结识 · ${list.length}</small>${list.map(row).join('')}</div>` : c.empty('people-arrows', '还没有记录任何关系')}
      </div>`,
      core: sel ? `<div class="pad rel-dossier">${relDossier(c, sel)}</div>` : `<div class="pad sparse">${c.empty('people-arrows', '还没有记录任何关系')}</div>`,
      right: `<div class="pad">${c.head('location-dot', '此地', 'Present', '', here ? `<span class="legend rel-here" title="${c.esc(locText(c, c.ch.状态?.位置))}">${c.esc(locText(c, c.ch.状态?.位置))}</span>` : '')}
        ${present.length ? `<div class="list q-list rel-list"><small class="list-cap">在场 · ${present.length}</small>${present.sort((a, b) => !!c.ch.社交?.关系?.[b] - !!c.ch.社交?.关系?.[a]).map(hereRow).join('')}</div>` : c.empty('location-dot', here ? '此地没有其他在册的人' : '位置未记录')}
      </div>`,
    };
  };
  // 关系档案（主屏）：名片（身份 / 等级 / 武魂 / 年龄 / 所在）→ 羁绊（关系称谓 + 双向好感）→ 武魂相关度 → 交集（共同势力 / 共同熟人）→ 查看 TA
  const relDossier = (c, name) => {
    const b = bondOf(c, name), o = b.o, a = o?.属性 || {}, src = c.avatarSrc(name);
    const lv = o ? c.num(a.等级) : null, soul = o?.第1武魂?.表象名称 || o?.第1武魂?.名称;
    const same = o && locSegs(c, o.状态?.位置) === locSegs(c, c.ch.状态?.位置) && !!locSegs(c, o.状态?.位置);
    const role = b.mine?.对方身份 || o?.社交?.主身份 || '';
    const myF = c.ch.社交?.势力 || {}, theirF = o?.社交?.势力 || {};
    const facs = Object.keys(myF).filter(k => theirF[k]);
    const mutual = Object.keys(c.ch.社交?.关系 || {}).filter(n => n !== name && o?.社交?.关系?.[n]);
    const view = o ? `<button class="cta" type="button" data-view-char="${c.esc(name)}"><i class="fa-solid fa-eye"></i>查看 ${c.esc(name)}</button>` : '';
    const hero = `<div class="rd-hero">
        <span class="mini-ava rd-face">${src ? `<img src="${c.esc(src)}" alt="">` : c.esc(String(name).slice(-2, -1) || name[0])}</span>
        <div class="rd-id">
          <div class="rd-name"><strong>${c.esc(name)}</strong>${lv != null ? `<span class="rd-lv"><b>${lv}</b>级 · ${c.esc(c.rankTitle(lv))}</span>` : ''}</div>
          <div class="rd-role" title="${c.esc(role)}">${c.esc(role || '—')}</div>
          <div class="plaques">${soul ? `<span class="plq" style="--pc:#a98bff" data-hint="第一武魂">${c.esc(soul)}</span>` : ''}${o && !c.blank(a.年龄) ? `<span class="plq" style="--pc:#7fb0e0">${Math.floor(c.num(a.年龄))} 岁</span>` : ''}<span class="plq${same ? '' : ' dim'}" style="--pc:${same ? '#3fd58a' : '#8a9ab3'}" data-hint="${same ? '与你同在此地' : '所在'}"><i class="fa-solid fa-location-dot"></i> ${c.esc(locText(c, o?.状态?.位置))}</span></div>
        </div>
      </div>`;
    const bond = b.mine ? (() => {
      const s = syncOf(c, b.mine), P = c.P('社交', '关系', name);
      return `<div class="rd-bond">
          <div class="rd-tie"><small>关系</small><strong>${c.ed(b.mine.关系 || '', [...P, '关系'])}</strong>${b.theirs && b.theirs.关系 && b.theirs.关系 !== b.mine.关系 ? `<span class="rd-tie-back" data-hint="${c.esc(name)} 那边记的关系">TA 记作 ${c.esc(b.theirs.关系)}</span>` : ''}</div>
          <div class="rd-gauges">${affGauge(c, `你对 ${name}`, b.aff, [...P, '好感度'])}${affGauge(c, `${name} 对你`, b.back, b.theirs ? ['char', name, '社交', '关系', c.name, '好感度'] : null)}</div>
        </div>
        <div class="rd-sync">
          <div class="rd-sync-top"><small>武魂相关度</small><b>${s.total}</b><span class="rd-sync-eq">基础 ${c.ed(s.base == null ? '—' : String(s.base), [...P, '武魂相关度基础'], { kind: 'number', integer: true, min: 0, max: 100, raw: s.base ?? 0 })} + 好感加成 ${s.bonus}</span></div>
          <div class="rd-sync-bar"><i style="width:${Math.min(100, s.total)}%"></i><span class="rd-sync-gate" style="left:70%" data-hint="武魂相关度 ≥70 时可触发武魂融合；好感每 10 点加 1，最多加 20"></span></div>
        </div>`;
    })() : `<div class="rd-bond rd-bond-none"><i class="fa-solid fa-user-plus"></i><span>尚未结识</span></div>`;
    // 关系的实际作用（与各系统同一规则）：情报可见度（运行时判定）、交易成交率（基础 60% + 好感 × 0.25）、
    // 私人代工（好感 ≥50 半价、≥80 免费，成功率每 10 点好感 +1，需同地）、交手记录（战斗历史按对手名记）
    const vf = c.rt('判断运行时角色间情报可见度_V1'), vis = o && typeof vf === 'function' ? vf(c.ch, c.name, o, name) : null;
    const af = b.aff ?? 0, trade = Math.floor(af * .25), fight = c.ch.战斗历史?.[name];
    const jobs = c.entries(o?.副职业).filter(([, j]) => c.num(j?.等级) > 0);
    const fee = af >= 80 ? '免费' : af >= 50 ? '半价' : '全额';
    const effects = `<div class="tiles four rd-fx">
        <div class="tile" data-hint="${c.esc(`决定剧情里你能掌握 ${name} 的哪些信息。${vis?.依据 ? `依据：${vis.依据}` : ''}`)}">${c.sock('eye')}<b>${c.esc(vis?.状态 || '—')}</b><small>情报</small></div>
        <div class="tile" data-hint="与 ${c.esc(name)} 交易时成交率基础 60%，好感每 4 点 ±1%，再按出价高低增减，范围 5% ~ 95%">${c.sock('scale-balanced', 'gd')}<b>${sign(trade)}%</b><small>交易成交率</small></div>
        <div class="tile${jobs.length ? '' : ' dim'}" data-hint="${jobs.length ? `请 ${c.esc(name)} 当面代工（需同在一地）：好感 ≥50 代工费减半，≥80 免费；成功率按好感每 10 点 +1` : `${c.esc(name)} 没有副职业，不能代工`}">${c.sock('hammer')}<b>${jobs.length ? `${fee} · ${sign(Math.floor(af / 10))}` : '—'}</b><small title="${c.esc(jobs.map(([k, j]) => `${k} ${c.num(j.等级)} 级`).join('、'))}">私人代工${jobs.length ? ` · ${c.esc(jobs.map(([k, j]) => `${k} ${c.num(j.等级)}级`).join('、'))}` : ''}</small></div>
        <div class="tile${fight ? '' : ' dim'}">${c.sock('hand-fist', 'vp')}<b>${fight ? `${c.fmt(fight.次数)} 次` : '—'}</b><small>交手${fight && c.num(fight.最近tick) > 0 ? ` · 最近 ${c.esc(c.tickDate(fight.最近tick))}` : ''}</small></div>
      </div>`;
    const chips = (arr, fn) => arr.length ? `<div class="rd-chips">${arr.map(fn).join('')}</div>` : '<span class="rd-nil">—</span>';
    const shared = `<div class="rd-shared">
        <div><small>共同势力</small>${chips(facs, k => `<span class="rd-chip" data-hint="你：${c.esc(myF[k]?.身份 || '—')}　${c.esc(name)}：${c.esc(theirF[k]?.身份 || '—')}"><i class="fa-solid fa-flag"></i>${c.esc(k)}<em>${c.esc(theirF[k]?.身份 || '')}</em></span>`)}</div>
        <div><small>共同熟人</small>${chips(mutual, n => `<button type="button" class="rd-chip" data-set="relsel=${c.esc(n)}">${c.miniAva(n)}${c.esc(n)}</button>`)}</div>
      </div>`;
    return `${hero}${bond}${effects}${shared}${view ? `<div class="acts">${view}</div>` : ''}`;
  };

  // 身份：不是「列表选一项」的页，所以不拆左翼——左翼折成侧轨，主屏 = 身份名片（主身份 / 名望 / 家世）+ 势力与称号两栏
  // （没有时以空状态占位，附各方势力入口）；右翼 = 特殊权限（悬停看详情）与去关系 / 情报，没有特殊权限时也折成侧轨
  const identity = c => {
    const so = c.ch.社交 || {}, titles = c.entries(so.称号), facs = c.entries(so.势力);
    const rels = c.entries(so.关系).length, intel = (c.ch.已掌握情报 || []).length;
    const privs = c.entries(c.S.world.特殊权限).filter(([, p]) => p.持有人 === c.player);
    return {
      tag: 'CORE · IDENTITY', wide: privs.length ? 'l' : 'both',
      railL: `<div class="rail rail-stack"><div class="rail-item">${c.sock('flag', 'gd')}<b>${facs.length}</b><small>势力</small></div><div class="rail-item">${c.sock('crown', 'gd')}<b>${titles.length}</b><small>称号</small></div></div>`,
      railR: `<div class="rail rail-stack"><button class="rail-item" type="button" data-go="page-archive/relations">${c.sock('people-arrows')}<b>${rels}</b><small>关系</small></button><button class="rail-item" type="button" data-go="page-terminal/intel">${c.sock('eye')}<b>${intel}</b><small>情报</small></button></div>`,
      core: `<div class="pad detail">
        <div class="q-title">${c.sock('landmark', 'gd')}<span class="chip">主身份</span><h2>${c.ed(c.blank(so.主身份) ? '身份未记录' : so.主身份, c.P('社交', '主身份'), { raw: c.blank(so.主身份) ? '' : so.主身份 })}</h2></div>
        <div class="fame"><div><small>名望</small><b>${c.val(so.名望等级, '名望未定')}</b></div><div><small>声望</small><b class="num">${c.ed(c.fmt(so.声望 || 0), c.P('社交', '声望'), { kind: 'number', integer: true, raw: c.num(so.声望) })}</b></div><div><small>称号</small><b class="num">${titles.length}</b></div><div><small>势力</small><b class="num">${facs.length}</b></div></div>
        <section class="sec"><h3>家世<span class="en">Lineage</span></h3><p class="narr">${c.ed(c.blank(so.家世描述) ? '未记录' : so.家世描述, c.P('社交', '家世描述'), { kind: 'text', raw: c.blank(so.家世描述) ? '' : so.家世描述 })}</p></section>
        <div class="dossier id-cols">
          <section class="sec"><h3>所属势力<span class="en">${facs.length || 'Factions'}</span><button class="key-s h3-act" type="button" data-go="page-world/faction"><i class="fa-solid fa-chess-rook"></i> 各方势力</button></h3>
            ${facs.length ? `<div class="wear">${facs.map(([f, x]) => `<div class="wear-row">${c.sock('flag', 'gd')}<small>${c.ed(x.身份 || '成员', c.P('社交', '势力', f, '身份'))}</small><b>${c.esc(f)}<span class="chip-s">权限 ${c.ed(c.fmt(x.权限级), c.P('社交', '势力', f, '权限级'), { kind: 'number', integer: true, min: 0, raw: c.num(x.权限级) })}</span></b></div>`).join('')}</div>` : c.empty('flag', '未加入任何势力')}</section>
          <section class="sec"><h3>称号<span class="en">${titles.length || 'Titles'}</span></h3>
            ${titles.length ? `<div class="wear">${titles.map(([t, x]) => `<div class="wear-row">${c.sock('crown', 'gd')}<small>${c.num(x.声望加成) ? `声望 +${c.fmt(x.声望加成)}` : '称号'}</small><b>${c.esc(t)}${x.来源 ? `<span class="chip-s">${c.esc(x.来源)}</span>` : ''}</b></div>`).join('')}</div>` : c.empty('crown', '暂无称号')}</section>
        </div>
      </div>`,
      right: `<div class="pad">${c.head('key', '特殊权限', 'Privileges', 'gd')}
        <div class="list q-list">${privs.map(([id, p]) => { const [ic, tint] = PRIV_KIND[p.权限?.类型] || ['key', '']; return `<button class="row priv-row" type="button" data-inspect="priv:${c.esc(id)}">${c.sock(ic, tint)}<div><strong>${c.esc(p.名称)}</strong><small>${privScope(c, p.权限)}</small></div><span class="end">${quotaPips(c, p.使用配额)}</span></button>`; }).join('')}</div>
        <div class="groove"></div>
        <div class="tiles"><button class="tile" type="button" data-go="page-archive/relations">${c.sock('people-arrows')}<b>${rels}</b><small>关系</small></button><button class="tile" type="button" data-go="page-terminal/intel">${c.sock('eye')}<b>${intel}</b><small>情报</small></button></div>
      </div>`,
    };
  };


  // 特殊权限：按 MVU 特殊权限Schema 的四种类型（资格 / 折扣 / 物品选择 / 奖励加成）各自摘要适用范围；
  // 配额用格子表示，悬停出完整浮窗；两翼折成侧轨（持有数 / 即将到期数）
  const PRIV_KIND = { 资格: ['id-badge', ''], 折扣: ['percent', 'gd'], 物品选择: ['gift', 'sp'], 奖励加成: ['arrow-up-right-dots', 'vp'] };
  const privScope = (c, q = {}) => q.类型 === '资格' ? `可参加：${c.esc(q.项目)}`
    : q.类型 === '折扣' ? `支付 ${Math.round(c.num(q.支付比例) * 100)}%${[q.地点, q.商店, q.物品分类, q.物品].filter(Boolean).length ? ' · ' + [q.地点, q.商店, q.物品分类, q.物品].filter(Boolean).map(c.esc).join(' / ') : ''}`
    : q.类型 === '物品选择' ? `从 ${c.esc(q.来源)} 选 ${c.fmt(q.数量)} 件${q.品质 ? ' · ' + c.esc(q.品质) : ''}${q.分类 ? ' · ' + c.esc(q.分类) : ''}`
    : q.类型 === '奖励加成' ? `${c.esc(q.来源)} 奖励 ×${c.num(q.倍率)}` : '';
  const quotaPips = (c, u) => !u ? '<span class="chip-s">不限次数</span>' : `<span class="pips" title="剩余 ${u.剩余} / ${u.上限}">${Array.from({ length: Math.min(12, c.num(u.上限)) }, (_, i) => `<i class="${i < c.num(u.剩余) ? 'on' : ''}"></i>`).join('')}${c.num(u.上限) > 12 ? `<b>${u.剩余}/${u.上限}</b>` : ''}</span>`;
  // 特殊权限操作（原项目赛事权限运行时）：物品选择权限从候选里领取一件；任何权限可撤销
  const privActs = (c, id, p) => {
    if (!c.isPlayer || !c.rt('__LWCS_ERA_RUNTIME_INTEGRATION_V1__')) return '';
    const q = p.权限 || {}, act = (action, payload, confirm, cls = 'key-s') => `<button class="${cls}" type="button" data-confirm="${c.esc(confirm)}" data-act="${c.esc(JSON.stringify({ name: 'competition', action, payload }))}">`;
    let claim = '';
    if (q.类型 === '物品选择') {
      const cands = (c.rt('__LWCS_COMPETITION_PRIVILEGE_RUNTIME__')?.生成物品选择候选?.(c.S, p) || []).slice(0, 100), ui = c.state.ui, pick = (ui.privPick || {})[id] || cands[0]?.物品名 || '';
      claim = cands.length ? `<div class="groove"></div><span class="lbl">领取物品</span><div class="pick-row">${c.pick('privPick:' + id, pick, cands.map(x => ({ value: x.物品名, label: x.物品名 })))}</div>${act('领取物品选择', { 权限ID: id, 物品: pick }, `用「${p.名称}」领取「${pick}」×${c.fmt(q.数量 || 1)}`, 'cta')}<i class="fa-solid fa-gift"></i>领取</button>` : '<span class="lbl">当前没有可选的物品</span>';
    }
    return claim + `<div class="act-row">${act('撤销权限', { 权限ID: id }, `撤销「${p.名称}」，撤销后不能恢复`, 'key-s danger')}<i class="fa-solid fa-ban"></i> 撤销权限</button></div>`;
  };
  document.addEventListener('picker:change', e => {
    if (!String(e.detail.path).startsWith('privPick:')) return;
    const ui = window.COCKPIT.ctx().state.ui; (ui.privPick = ui.privPick || {})[e.detail.path.slice(9)] = e.detail.value; window.COCKPIT.refresh();
  });
  const privInspect = (c, kind, id) => {
    const p = c.S.world.特殊权限?.[id]; if (!p) return '';
    const q = p.权限 || {}, u = p.使用配额, [ic, tint] = PRIV_KIND[q.类型] || ['key', ''];
    const scope = Object.entries(q).filter(([k]) => k !== '类型').map(([k, v]) => [k, k === '支付比例' ? `${Math.round(c.num(v) * 100)}%` : k === '倍率' ? `×${c.num(v)}` : c.esc(v)]);
    return `<div class="insp-head">${c.sock(ic, tint)}<div><strong style="font-size:1.1em">${c.esc(p.名称)}</strong><br><small>${c.esc(q.类型)} · ${privScope(c, q)}</small></div><button class="x" type="button" data-close-inspector aria-label="关闭">×</button></div>
      <div class="groove"></div>
      ${c.kv(scope)}
      ${c.kv([['配额', u ? `剩余 ${u.剩余} / ${u.上限}${u.重置周期 ? ` · 每${c.esc(u.重置周期)}重置` : ''}` : '不限次数'], u?.下次重置tick ? ['下次重置', c.tickDate(u.下次重置tick)] : null, ['到期', p.到期tick ? c.tickDate(p.到期tick) : '长期有效']].filter(Boolean))}
      ${privActs(c, id, p)}`;
  };

  // 角色目录：左翼 = 范围筛选（全部 / 同地 / 已结识 / 其他地点），主屏 = 选角式竖牌（点选），右翼 = 选中角色的名片与切换查看。
  // 牌上直接标玩家、正在查看、已结识与好感
  const DIR_TABS = ['全部', '同地', '已结识', '其他地点'];
  const directory = c => {
    const names = Object.keys(c.S.char), me = c.S.char[c.player], here = me?.状态?.位置;
    const rel = me?.社交?.关系 || {}, loc = n => String(c.S.char[n]?.状态?.位置 || '未知').replace(/^斗罗大陆-/, '').replace(/-/g, ' · ');
    const near = names.filter(n => locSegs(c, here) && locSegs(c, c.S.char[n].状态?.位置) === locSegs(c, here)), far = names.filter(n => !near.includes(n)), known = names.filter(n => rel[n]);
    const pool = { 全部: names, 同地: near, 已结识: known, 其他地点: far }, tab = pool[c.state.ui.dtab2] ? c.state.ui.dtab2 : '全部';
    const sel = c.name;
    const card = n => {
      const x = c.S.char[n], lv = c.num(x.属性?.等级), r = rel[n], aff = c.num(r?.好感度);
      const tags = [n === c.player ? '<span class="rc-tag gold">玩家</span>' : '', n === c.name && n !== c.player ? '<span class="rc-tag blue">正在查看</span>' : '', r ? `<span class="rc-tag ${aff >= 0 ? 'warm' : 'cold'}"><i class="fa-solid fa-handshake-simple"></i> ${aff >= 0 ? '+' : ''}${c.fmt(aff)}</span>` : ''].join('');
      return `<button class="rc${n === c.name ? ' sel on' : ''}" type="button" data-view-char="${c.esc(n)}" aria-current="${n === c.name}" data-hint="${n === c.name ? '正在查看' : `切换查看${c.esc(n)}`}">
        <span class="rc-lv">Lv.${lv}</span>${c.miniAva(n)}
        <strong>${c.esc(n)}</strong><em>${c.rankTitle(lv)}${x.属性?.精神境界 ? ' · ' + c.esc(x.属性.精神境界) : ''}</em>
        <small>${c.esc(x.社交?.主身份 || '')}</small>
        ${x.状态?.位置 !== here ? `<small class="rc-loc"><i class="fa-solid fa-location-dot"></i> ${c.esc(loc(n))}</small>` : ''}
        ${tags ? `<span class="rc-tags">${tags}</span>` : ''}
      </button>`;
    };
    const groups = tab === '全部' ? [[`同在 · ${loc(c.player)}`, 'Here', near], ['其他地点', 'Elsewhere', far]] : [[tab, '', pool[tab]]];
    return {
      tag: 'CORE · ROSTER',
      left: `<div class="pad">${c.head('users', '目录', 'Roster', 'gd')}
        <div class="list">${DIR_TABS.map(k => `<button class="row${k === tab ? ' on' : ''}" type="button" data-set="dtab2=${k}" aria-current="${k === tab}">${c.sock({ 全部: 'users', 同地: 'location-dot', 已结识: 'handshake-simple', 其他地点: 'map' }[k], k === tab ? 'gd' : '')}<div><strong>${k}</strong></div><span class="end">${pool[k].length}</span></button>`).join('')}</div>
      </div>`,
      core: `<div class="pad">
        ${c.search('roster', '名字 / 身份 / 地点')}
        ${groups.filter(g => g[2].length).map(([h, en, arr]) => `<section class="sec"><h3>${c.esc(h)}${en ? `<span class="en">${en}</span>` : ''}</h3><div class="roster">${arr.map(card).join('')}</div></section>`).join('') || c.empty('users', `没有「${tab}」的角色`)}
      </div>`,
      right: `<div class="pad">${charDetail(c, sel)}</div>`,
    };
  };
  // 角色名片（右翼）：正在查看的角色的身份 / 年龄 / 武魂 / 所在；查看的不是玩家时给「回到玩家」，可删除（桥接先切回玩家再删，两步确认）
  const charDetail = (c, name) => {
    const x = c.S.char[name]; if (!x) return '';
    const souls = [x.第1武魂?.表象名称, x.第2武魂?.表象名称].filter(v => !c.blank(v)).map(c.esc).join(' / ');
    return `<div class="insp-head">${c.miniAva(name)}<div><strong style="font-size:1.1em">${c.esc(name)}</strong><br><small class="lbl">Lv.${c.esc(x.属性?.等级)} · ${c.esc(x.属性?.精神境界 || '')}</small></div></div>
      <div class="tiles">
        <div class="tile">${c.sock('landmark')}<b>${c.esc(x.社交?.主身份 || '—')}</b><small>身份</small></div>
        <div class="tile">${c.sock('cake-candles')}<b>${c.esc(x.属性?.年龄 ?? '—')} 岁</b><small>年龄</small></div>
        <div class="tile">${c.sock('fire')}<b>${souls || '—'}</b><small>武魂</small></div>
        <div class="tile">${c.sock('location-dot')}<b>${c.esc(String(x.状态?.位置 || '未知').replace(/^斗罗大陆-/, '').replace(/-/g, ' · '))}</b><small>所在</small></div>
      </div>
      <div class="acts">${name !== c.player ? `<button class="cta" type="button" data-view-char="${c.esc(c.player)}"><i class="fa-solid fa-user"></i>回到${c.esc(c.player)}</button>` : ''}
      ${name !== c.player ? `<button class="key-s danger" type="button" data-confirm="${c.esc(`删除角色「${name}」，并清理其他角色关系表里对它的引用`)}" data-act="${c.esc(JSON.stringify({ name: 'deleteChar', char: name }))}"><i class="fa-solid fa-trash"></i> 删除角色</button>` : ''}</div>`;
  };

  document.addEventListener('click', e => {
    const c = window.COCKPIT.ctx?.(); if (!c) return;
    if (e.target.closest('[data-add-feature]')) { const arr = c.ch.外貌?.特殊特征; window.COCKPIT.write([{ path: c.P('外貌', '特殊特征'), value: [...(Array.isArray(arr) ? arr : []), '新特征'] }]); return; }
    if (e.target.closest('[data-wound-add]')) { c.state.ui.woundForm = true; window.COCKPIT.refresh(); setTimeout(() => document.querySelector('[data-wf-part]')?.focus(), 30); return; }
    const wp = e.target.closest('[data-wf-part]'), wd = e.target.closest('[data-wf-deg]');
    if (wp || wd) {
      const f = (wp || wd).closest('.wound-form'), sel = wp ? '[data-wf-part]' : '[data-wf-deg]', b = wp || wd;
      f.querySelectorAll(sel).forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', x === b); });
      if (wd) { f.dataset.deg = wd.dataset.wfDeg; return; }
      f.dataset.part = wp.dataset.wfPart; const other = f.querySelector('[data-wf="part"]'); other.hidden = wp.dataset.wfPart !== '其他'; if (!other.hidden) other.focus();
      return;
    }
    if (e.target.closest('[data-wound-cancel]')) { c.state.ui.woundForm = false; window.COCKPIT.refresh(); return; }
    if (e.target.closest('[data-wound-save]')) {
      const f = e.target.closest('.wound-form'), other = f.querySelector('[data-wf="part"]'), part = (f.dataset.part === '其他' ? other.value : f.dataset.part || '').trim();
      if (!part) { (f.dataset.part === '其他' ? other : f.querySelector('[data-wf-part]')).focus(); f.querySelector('.wf-chips').classList.add('need'); return; }
      c.state.ui.woundForm = false;
      window.COCKPIT.write([{ path: c.P('状态', '受伤部位', part), value: { 程度: f.dataset.deg || '轻', 描述: f.querySelector('[data-wf="desc"]').value.trim() } }]);
    }
  });

  // 日常行动：点下时先调原项目预演（克隆结算 + 差异），能行动就把变化写进确认条，确认后由原项目执行；不能行动直接给原因
  document.addEventListener('click', e => {
    const opt = e.target.closest('.opts .opt'); if (opt) {
      const pad = opt.closest('.pad'), pick = pad?.querySelector('.train-pick'), sup = pad?.querySelector('.supply-pick');
      if (pick) pick.hidden = !/训练/.test(opt.textContent);
      if (sup) sup.hidden = !/冥想/.test(opt.textContent);
    }
    const t = e.target.closest('[data-routine]'); if (!t) return;
    const box = t.closest('.pad'), action = box?.querySelector('.opt.on')?.childNodes[1]?.textContent?.trim() || '休整';
    const minutes = Number(box?.querySelector('[data-dur-box] output')?.dataset.min) || 60, project = box?.querySelector('.train-pick [data-pick].on')?.dataset.project || '力量';
    // 冥想可带一瓶奶瓶（冥想补给），选「不用奶瓶」时为空
    const supply = action === '冥想' ? box?.querySelector('.supply-pick [data-pick].on')?.dataset.supply || '' : '';
    const label = `${action}${action === '训练' ? '·' + project : ''}${supply ? '·饮用' + supply : ''} ${minutes} 分钟，结束于 ${window.COCKPIT.endAt(window.COCKPIT.ctx(), minutes)}`;
    delete t.dataset.blocked;
    const p = window.COCKPIT.preview('routine', { action, minutes, project, supply });
    if (p && p.allowed === false) { t.dataset.blocked = p.reason || '当前不能进行这项行动'; delete t.dataset.confirm; delete t.dataset.act; return; }
    const changes = (p?.changes || []).map(x => `${x.label} ${x.before} → ${x.after}`).join('，');
    t.dataset.confirm = changes ? `${label}；${changes}` : label;
    t.dataset.act = JSON.stringify({ name: 'routine', action, minutes, project, supply });
  }, true);

  // 私密档案：不在任何导航里，只由长按角色名经桥接复核后路由进来；数据为 null（规则不满足）时页面不存在，退回总览。
  // 字段与旧详情页一致（桥接 构建私密档案数据），这里只负责座舱样式的渲染与编辑
  const privEd = (c, x) => c.ed(x.value, x.path, { kind: x.kind || 'string', options: x.options, values: x.values, raw: x.value, integer: x.kind === 'number' });
  const privField = (c, x) => `<div class="tile${x.wide ? ' wide' : ''}${x.tone ? ' ' + x.tone : ''}"><b>${privEd(c, x)}</b><small>${c.esc(x.label)}</small></div>`;
  const privItem = (c, x) => x.k === 'bar' ? `<div class="priv-bar"><span>${c.esc(x.label)}</span><b>${c.ed(x.value, x.path, { kind: 'number', integer: true, min: 0, max: x.max, raw: x.value })}<small> / ${x.max}</small></b>${c.bar('hp', x.value, x.max)}</div>`
    : x.k === 'multi' ? `<div class="tile wide"><b>${x.parts.map(q => c.ed(q.value, q.path, { kind: q.kind, raw: q.value })).join(' / ')}</b><small>${c.esc(x.label)}</small></div>`
    : x.k === 'tags' ? `<div class="priv-tags"><span class="lbl">${c.esc(x.label)}</span><div class="plaques">${x.list.map(t => `<span class="plq">${c.ed(t.value, t.path, { raw: t.value })}<button class="plq-x" type="button" data-del-path="${c.esc(JSON.stringify(t.path))}" aria-label="删除"><i class="fa-solid fa-xmark"></i></button></span>`).join('')}<button class="plq add" type="button" data-priv-add="${c.esc(JSON.stringify(x.path))}" aria-label="添加${c.esc(x.label)}"><i class="fa-solid fa-plus"></i></button></div></div>`
    : x.k === 'part' ? `<section class="priv-part"><header>${c.sock('gem')}<strong>${c.esc(x.name)}</strong><span class="chip">开发 ${c.ed(x.dev.value, x.dev.path, { kind: 'number', integer: true, raw: x.dev.value })}</span></header><div class="tiles">${x.fields.map(f => privField(c, { ...f, wide: f.kind === 'text' })).join('')}</div></section>`
    : privField(c, x);
  const privSec = (c, s) => { const bars = s.items.filter(x => x.k === 'bar' || x.k === 'tags' || x.k === 'part'), rest = s.items.filter(x => !bars.includes(x));
    return `<section class="sec priv-sec"><h3>${c.esc(s.title)}</h3>${bars.map(x => privItem(c, x)).join('')}${rest.length ? `<div class="tiles${s.counts ? ' three' : ''}">${rest.map(x => privItem(c, x)).join('')}</div>` : ''}${!s.items.length && s.empty ? `<span class="lbl">${c.esc(s.empty)}</span>` : ''}</section>`; };
  const privateView = c => {
    const d = window.COCKPIT.privateArchive?.();
    if (!d) { c.state.page['page-archive'] = 'status'; return status(c); }
    const [desire, body, cycle, hist, kink, parts] = d.sections;
    return {
      tag: 'CORE · PRIVATE',
      left: `<div class="pad">${c.head('heart', desire.title, '', 'hp')}${privSec(c, { ...desire, title: '' }).replace('<h3></h3>', '')}${privSec(c, cycle)}</div>`,
      core: `<div class="pad">${c.head('lock', '私密档案', 'Private', 'hp')}${privSec(c, body)}${privSec(c, hist)}${privSec(c, kink)}</div>`,
      right: `<div class="pad">${c.head(parts.icon, parts.title, '', 'hp')}${privSec(c, { ...parts, title: '' }).replace('<h3></h3>', '')}</div>`,
    };
  };
  document.addEventListener('click', e => { const t = e.target.closest?.('[data-priv-add]'); if (!t) return; const path = JSON.parse(t.dataset.privAdd), cur = path.reduce((o, k) => o?.[k], window.COCKPIT.ctx().S); window.COCKPIT.write([{ path, value: [...(Array.isArray(cur) ? cur : []), '新条目'] }]); });
  window.COCKPIT.addRoute?.('privateArchive', () => { if (!window.COCKPIT.privateArchive?.()) return false; window.COCKPIT.go('page-archive', 'private'); return true; });

  window.COCKPIT.register('page-archive', {
    label: '角色', icon: 'user', tag: 'CORE · STATUS',
    keys: [
      { id: 'status', icon: 'gauge-high', label: '总览', view: status, inspect: (c, kind, id, mode) => kind === 'sk' ? window.COCKPIT.skillCard?.(c, id, mode) || '' : '' },
      { id: 'profile', icon: 'id-card', label: '档案', view: profile },
      { id: 'growth', icon: 'chart-line', label: '成长', view: growth },
      { id: 'relations', icon: 'people-arrows', label: '关系', view: relations },
      { id: 'identity', icon: 'landmark', label: '身份', view: identity, inspect: privInspect },
      { id: 'directory', icon: 'users', label: '目录', view: directory },
      // 不在任何导航里：只有 privateArchive 路由（长按角色名）能进
      { id: 'private', icon: 'lock', label: '私密档案', hidden: true, view: privateView },
    ],
  });
})();
