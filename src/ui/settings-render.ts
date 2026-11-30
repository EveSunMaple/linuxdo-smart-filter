import { app } from '../context';
import { type Affinity, interestReady, loadInterestProfile, topAffinities } from '../interest';
import { type CategoryRecord, categoryNameOf } from '../page';
import { RULE_COLORS } from '../presets';
import { PROFILES } from '../profiles';
import { loadSeenProfile, type SeenMode, seenStats } from '../seen';
import { exportJSON, getConfig } from '../store';
import type { Rule, RuleWhen } from '../types';
import { escAttr, escHtml } from './common';

export type Tab = 'rules' | 'lexicons' | 'seen' | 'interest' | 'data';

function renderProfiles(): string {
  return (
    '<div class="ldf-profiles"><div class="ldf-profiles-head"><b>一键方案</b><span class="ldf-hint">覆盖预设规则，自定义规则保留；刷新页面后生效</span></div>' +
    '<div class="ldf-profile-grid">' +
    PROFILES.map(
      (p) =>
        '<button type="button" class="ldf-profile" data-act="profile" data-profile="' +
        escAttr(p.id) +
        '"><b>' +
        escHtml(p.name) +
        '</b><span>' +
        escHtml(p.tagline) +
        '</span><em>' +
        escHtml(p.description) +
        '</em></button>',
    ).join('') +
    '</div></div>'
  );
}

function parents(): CategoryRecord[] {
  const map = app().getCatMap();
  if (!map) return [];
  const out: CategoryRecord[] = [];
  map.byId.forEach((c) => {
    if (c.parentId === null) out.push(c);
  });
  out.sort((a, b) => a.name.localeCompare(b.name, 'zh'));
  return out;
}

function summarize(rule: Rule): string {
  const w = rule.when || {};
  const parts: string[] = [];
  if (w.categoryNames?.length) parts.push(`板块：${w.categoryNames.join('/')}`);
  if (w.tagsAny?.length) parts.push(`标签含：${w.tagsAny.join('/')}`);
  if (w.tagsNone?.length) parts.push(`标签不含：${w.tagsNone.join('/')}`);
  if (w.minAsk != null) parts.push(`提问词≥${w.minAsk}`);
  if (w.minBuzz != null) parts.push(`主题词≥${w.minBuzz}`);
  if (w.minShield != null) parts.push(`优质词≥${w.minShield}`);
  if (w.titleMinLen != null || w.titleMaxLen != null)
    parts.push(`标题长度 ${w.titleMinLen ?? 0}~${w.titleMaxLen ?? '∞'}`);
  if (w.titleRegexAny?.length) parts.push(`正则×${w.titleRegexAny.length}`);
  if (rule.mode === 'filter' && rule.shieldable === false) parts.push('硬过滤');
  const scope = rule.scope;
  if (scope && scope.type !== 'global') {
    const scopeText =
      scope.type === 'home'
        ? '仅首页流'
        : '仅板块页' +
          ((scope.categoryIds || []).length
            ? `（${(scope.categoryIds || []).map((id) => categoryNameOf(app().getCatMap(), id)).join('/')}）`
            : '') +
          (scope.includeHome ? '+首页' : '');
    parts.push(`作用域：${scopeText}`);
  }
  return parts.join(' · ') || '无条件';
}

export function renderHeader(inEditor: boolean, isNewRule: boolean): string {
  return (
    '<div class="ldf-modal-header"><div><div class="ldf-modal-title">' +
    (inEditor ? (isNewRule ? '新建规则' : '编辑规则') : 'LinuxDo 智能降噪过滤器') +
    '</div><div class="ldf-modal-sub">' +
    (inEditor ? '配置匹配条件与作用范围' : '按板块 / 标签 / 标题内容分诊，命中保护信号的帖子不会被过滤') +
    '</div></div><button type="button" class="ldf-modal-close" data-act="close" aria-label="关闭设置">✕</button></div>'
  );
}

export function renderTabs(activeTab: Tab): string {
  const t = (key: Tab, label: string): string =>
    '<button type="button" role="tab" aria-selected="' +
    (activeTab === key ? 'true' : 'false') +
    '" class="ldf-tab' +
    (activeTab === key ? ' ldf-on' : '') +
    '" data-tab="' +
    key +
    '">' +
    label +
    '</button>';
  return `<div class="ldf-tabs" role="tablist">${t('rules', '规则')}${t('lexicons', '词库')}${t('seen', '已读')}${t('interest', '兴趣')}${t('data', '数据')}</div>`;
}

export function renderRulesTab(): string {
  const cfg = getConfig();
  const errors = app().ruleErrors();
  const rows = cfg.rules
    .map((r, i) => {
      const err = errors.get(r.id);
      const modeChip =
        r.mode === 'highlight'
          ? '<span class="ldf-chip ldf-highlight">保护</span><span class="ldf-dot" style="background:' +
            escAttr(r.color || '#1ca551') +
            '"></span>'
          : '<span class="ldf-chip ldf-filter">过滤</span>';
      return (
        '<div class="ldf-rule-row" data-id="' +
        escAttr(r.id) +
        '">' +
        '<label class="ldf-switch"><input type="checkbox" data-act="toggle" aria-label="' +
        escAttr(`启用规则：${r.name}`) +
        '"' +
        (r.enabled ? ' checked' : '') +
        '><span class="ldf-slider"></span></label>' +
        '<div class="ldf-rule-main">' +
        '<div class="ldf-rule-name">' +
        '<span class="ldf-chip">#' +
        (i + 1) +
        '</span>' +
        modeChip +
        escHtml(r.name) +
        (r.preset ? '<span class="ldf-chip">预设</span>' : '') +
        (err ? `<span class="ldf-chip ldf-err" title="${escAttr(err)}">⚠ ${escHtml(err)}</span>` : '') +
        '</div>' +
        '<div class="ldf-rule-sub">' +
        escHtml(summarize(r)) +
        '</div>' +
        '</div>' +
        '<button type="button" class="ldf-mini" data-act="up" title="上移" aria-label="上移"' +
        (i === 0 ? ' disabled' : '') +
        '>↑</button>' +
        '<button type="button" class="ldf-mini" data-act="down" title="下移" aria-label="下移"' +
        (i === cfg.rules.length - 1 ? ' disabled' : '') +
        '>↓</button>' +
        '<button type="button" class="ldf-btn" data-act="edit">编辑</button>' +
        (r.preset ? '' : '<button type="button" class="ldf-btn ldf-danger" data-act="del">删除</button>') +
        '</div>'
      );
    })
    .join('');
  return (
    renderProfiles() +
    '<div class="ldf-toolbar"><button type="button" class="ldf-btn ldf-primary" data-act="add">+ 新建规则</button><span class="ldf-spacer"></span><button type="button" class="ldf-btn" data-act="reset-presets">恢复默认预设</button></div>' +
    (rows || '<div class="ldf-drawer-empty">暂无规则</div>') +
    '<div class="ldf-hint">规则按顺序判定：保护（高亮）规则优先于过滤规则；顺序影响保护色的优先级。修改后点击右下角「刷新页面」完全生效。</div>'
  );
}

export function renderLexiconsTab(): string {
  const lex = getConfig().lexicons;
  return (
    '<div class="ldf-field"><label>提问词库（每行一个，也支持逗号分隔）</label><textarea class="ldf-textarea" id="ldf-lex-ask">' +
    escHtml(lex.ask.join('\n')) +
    '</textarea><div class="ldf-hint">标题命中这些词视为「求助/咨询」信号，如：求助、请问、有没有、推荐……留空则仅保留问句结尾判定。</div></div>' +
    '<div class="ldf-field"><label>主题词库（账号 / 消费 / 风控类）</label><textarea class="ldf-textarea" id="ldf-lex-buzz">' +
    escHtml(lex.buzz.join('\n')) +
    '</textarea><div class="ldf-hint">如：账号、额度、KYC、拼车、降智…… 与提问词组合时降噪效果最好。留空则关闭主题词信号。</div></div>' +
    '<div class="ldf-field"><label>保护词库（优质内容信号）</label><textarea class="ldf-textarea" id="ldf-lex-shield">' +
    escHtml(lex.shield.join('\n')) +
    '</textarea><div class="ldf-hint">标题命中这些词的帖子会被视为优质内容，任何可保护的过滤规则都不会误杀它，如：开源、教程、实测、避坑……留空则关闭保护词豁免。</div></div>' +
    '<div class="ldf-inline"><button type="button" class="ldf-btn ldf-primary" data-act="save-lex">保存词库</button><button type="button" class="ldf-btn" data-act="reset-lex">恢复默认词库</button></div>'
  );
}

function affinityChips(items: Affinity[], empty: string): string {
  if (!items.length) return `<span class="ldf-hint">${empty}</span>`;
  return items
    .map(
      (item) =>
        '<span class="ldf-interest-chip"><span>' +
        (item.kind === 'category' ? '板块' : '标签') +
        ' · ' +
        escHtml(item.label) +
        '</span><em>' +
        (item.value > 0 ? '+' : '') +
        item.value.toFixed(1) +
        '</em></span>',
    )
    .join('');
}

export function renderInterestTab(): string {
  const profile = loadInterestProfile();
  const ready = interestReady(profile);
  const map = app().getCatMap();
  const top = topAffinities(profile, map);
  const remain = Math.max(0, 3 - profile.events);
  const mode = (value: 'off' | 'highlight' | 'sort', label: string): string =>
    '<label><input type="radio" name="ldf-interest-mode" value="' +
    value +
    '"' +
    (profile.mode === value ? ' checked' : '') +
    '><span>' +
    label +
    '</span></label>';
  return (
    '<div class="ldf-field"><label>兴趣模式</label><div class="ldf-seg">' +
    mode('off', '关闭') +
    mode('highlight', '标记推荐') +
    mode('sort', '推荐优先') +
    '</div><div class="ldf-hint">' +
    (profile.mode === 'off'
      ? '已关闭：不再记录新行为，已有画像保留。'
      : ready
        ? '已生效：列表中的高兴趣主题会显示「为你推荐」，悬停徽标可看原因。'
        : `学习中：再记录 ${remain} 次行为后开始标记推荐。打开主题、停留、点赞、收藏或点击「感兴趣/少看」都会计入。`) +
    '</div></div>' +
    '<div class="ldf-interest-stats">' +
    '<div class="ldf-interest-stat"><b>' +
    profile.events +
    '</b><span>次本地行为</span></div>' +
    '<div class="ldf-interest-stat"><b>' +
    Object.keys(profile.rated).length +
    '</b><span>条手动反馈</span></div>' +
    '<div class="ldf-interest-stat"><b>' +
    (ready ? '已生效' : '学习中') +
    '</b><span>' +
    (ready ? '会参与列表标记' : '需要至少 3 次行为') +
    '</span></div>' +
    '</div>' +
    '<div class="ldf-interest-cols">' +
    '<div class="ldf-interest-col"><b>常看</b>' +
    affinityChips(top.positive, '还没有明显偏好，点几条「感兴趣」试试。') +
    '</div>' +
    '<div class="ldf-interest-col"><b>少看</b>' +
    affinityChips(top.negative, '还没有负向偏好。') +
    '</div>' +
    '</div>' +
    '<div class="ldf-field"><div class="ldf-hint">评分由板块/标签偏好、标题信号与热度组成；兴趣模式只影响标记与排序，不会直接隐藏主题。所有数据只写在本机，不上传，也不包含帖子正文。</div>' +
    '<div class="ldf-inline" style="margin-top:8px"><button type="button" class="ldf-btn" data-act="interest-reset">清空学习记录</button><span class="ldf-hint">规则、词库和豁免不受影响。</span></div></div>'
  );
}

export function renderSeenTab(): string {
  const profile = loadSeenProfile();
  const stats = seenStats(profile);
  const mode = (value: SeenMode, label: string): string =>
    '<label><input type="radio" name="ldf-seen-mode" value="' +
    value +
    '"' +
    (profile.mode === value ? ' checked' : '') +
    '><span>' +
    label +
    '</span></label>';
  const options = [3, 6, 10, 15, 30];
  if (!options.includes(profile.impressionSeconds)) options.push(profile.impressionSeconds);
  options.sort((a, b) => a - b);
  const modeHint =
    profile.mode === 'off'
      ? '已关闭：不再记录新的刷过行为，已有记录保留。'
      : profile.mode === 'badge'
        ? '只显示「刷过 / 新回复」标记，不折叠任何主题。'
        : '刷过的主题会从列表里收起；点顶栏的时钟按钮可随时查看、展开，不会被删除。';
  return (
    '<div class="ldf-field"><label>刷过降噪</label><div class="ldf-seg">' +
    mode('off', '关闭') +
    mode('badge', '仅标记') +
    mode('fold', '列表折叠') +
    '</div><div class="ldf-hint">' +
    modeHint +
    '</div></div>' +
    '<div class="ldf-field"><label for="ldf-seen-seconds">“刷过”的可见时长</label><select class="ldf-select" id="ldf-seen-seconds">' +
    options
      .map(
        (sec) =>
          '<option value="' +
          sec +
          '"' +
          (sec === profile.impressionSeconds ? ' selected' : '') +
          '>' +
          sec +
          ' 秒</option>',
      )
      .join('') +
    '</select><div class="ldf-hint">主题在列表里累计可见达到这个时长才算刷过；只在页面可见时计时，没滚到的主题不会被误判。</div></div>' +
    '<div class="ldf-interest-stats">' +
    '<div class="ldf-interest-stat"><b>' +
    stats.recorded +
    '</b><span>条刷过记录</span></div>' +
    '<div class="ldf-interest-stat"><b>' +
    stats.followed +
    '</b><span>条关注主题</span></div>' +
    '<div class="ldf-interest-stat"><b>' +
    (profile.mode === 'fold' ? '折叠' : profile.mode === 'badge' ? '仅标记' : '关闭') +
    '</b><span>当前模式</span></div>' +
    '</div>' +
    '<div class="ldf-field"><div class="ldf-hint">「关注」指反复打开、点赞、收藏或手动标过「感兴趣」的主题；它们有新回复时会留在原位并显示数量。所有记录只写在本机，不上传，也不包含帖子正文。</div>' +
    '<div class="ldf-inline" style="margin-top:8px"><button type="button" class="ldf-btn" data-act="seen-reset">清空刷过记录</button><span class="ldf-hint">不影响规则、词库与兴趣偏好。</span></div></div>'
  );
}

export function renderDataTab(): string {
  const cfg = getConfig();
  return (
    '<div class="ldf-field"><label>分享码</label><div class="ldf-hint">把规则和词库压成一段可粘贴的码，方便分享给朋友或在其他设备恢复。默认不包含兴趣画像；勾选后只附带板块/标签偏好，不含浏览记录和手动标记。</div>' +
    '<textarea class="ldf-textarea" id="ldf-share-out" readonly placeholder="点击「生成分享码」"></textarea>' +
    '<div class="ldf-inline" style="margin-top:8px"><button type="button" class="ldf-btn ldf-primary" data-act="gen-share">生成分享码</button><button type="button" class="ldf-btn" data-act="copy-share">复制分享码</button><label class="ldf-cat-item"><input type="checkbox" id="ldf-share-interest"> 包含兴趣画像</label></div>' +
    '<textarea class="ldf-textarea" id="ldf-share-in" placeholder="粘贴分享码后点击导入" style="margin-top:10px"></textarea>' +
    '<div class="ldf-inline" style="margin-top:8px"><button type="button" class="ldf-btn" data-act="import-share">导入分享码</button><span class="ldf-hint">导入会覆盖当前规则与词库；兴趣画像会与本地记录合并。</span></div></div>' +
    '<div class="ldf-field"><label>导出配置</label><textarea class="ldf-textarea" id="ldf-export" readonly>' +
    escHtml(exportJSON()) +
    '</textarea><div class="ldf-inline"><button type="button" class="ldf-btn" data-act="copy-export">复制导出内容</button><span class="ldf-hint">可粘贴保存，或在其他浏览器 / 设备导入。</span></div></div>' +
    '<div class="ldf-field"><label>导入配置</label><textarea class="ldf-textarea" id="ldf-import" placeholder="粘贴导出的 JSON 后点击导入"></textarea><div class="ldf-inline"><button type="button" class="ldf-btn" data-act="import">导入并覆盖</button></div></div>' +
    '<div class="ldf-field"><label>豁免名单</label><div class="ldf-hint">被豁免的主题 ID（每行一个）：</div><textarea class="ldf-textarea" id="ldf-ex-ids" style="min-height:60px">' +
    escHtml((cfg.exemptions.topicIds || []).join('\n')) +
    '</textarea><div class="ldf-hint" style="margin-top:8px">标题关键词豁免（包含这些词的标题不会被过滤）：</div><textarea class="ldf-textarea" id="ldf-ex-words" style="min-height:60px">' +
    escHtml((cfg.exemptions.titleKeywords || []).join('\n')) +
    '</textarea><div class="ldf-inline" style="margin-top:8px"><button type="button" class="ldf-btn ldf-primary" data-act="save-ex">保存豁免名单</button><button type="button" class="ldf-btn" data-act="clear-ex">清空豁免</button></div></div>'
  );
}

export function renderEditor(r: Rule, isNewRule: boolean): string {
  const w: RuleWhen = r.when || {};
  const map = app().getCatMap();
  const parentList = parents();
  const shieldEnabled = r.mode === 'highlight' || r.shieldable === false;
  const catPicker = (cls: string, selected: string[]): string => {
    if (!map) return '<div class="ldf-hint">板块映射未就绪（刷新页面后自动加载）</div>';
    return (
      '<div class="ldf-cat-list">' +
      parentList
        .map(
          (c) =>
            '<label class="ldf-cat-item"><input type="checkbox" class="' +
            cls +
            '" value="' +
            escAttr(c.name) +
            '"' +
            (selected.includes(c.name) ? ' checked' : '') +
            '>' +
            escHtml(c.name) +
            '</label>',
        )
        .join('') +
      '</div>'
    );
  };
  const scope = r.scope || { type: 'global' as const };
  const scopeCatPicker =
    map && parentList.length
      ? '<div class="ldf-cat-list" id="ldf-e-scopecats" style="display:' +
        (scope.type === 'category' ? 'flex' : 'none') +
        '">' +
        parentList
          .map(
            (c) =>
              '<label class="ldf-cat-item"><input type="checkbox" class="ldf-e-scopecat" value="' +
              c.id +
              '"' +
              ((scope.categoryIds || []).includes(c.id) ? ' checked' : '') +
              '>' +
              escHtml(c.name) +
              '</label>',
          )
          .join('') +
        '</div><label class="ldf-cat-item" id="ldf-e-includehome-wrap" style="display:' +
        (scope.type === 'category' ? 'inline-flex' : 'none') +
        ';margin-top:6px"><input type="checkbox" id="ldf-e-includehome"' +
        (scope.includeHome ? ' checked' : '') +
        '> 同时作用于首页流</label>'
      : '';
  return (
    '<div class="ldf-field"><label>规则名称</label><input class="ldf-input" id="ldf-e-name" value="' +
    escAttr(r.name) +
    '" placeholder="例如：开发调优·求助降噪"></div>' +
    '<div class="ldf-field"><label>规则类型</label><div class="ldf-inline">' +
    '<div class="ldf-seg"><label><input type="radio" name="ldf-e-mode" value="filter"' +
    (r.mode === 'filter' ? ' checked' : '') +
    '><span>过滤</span></label><label><input type="radio" name="ldf-e-mode" value="highlight"' +
    (r.mode === 'highlight' ? ' checked' : '') +
    '><span>保护高亮</span></label></div>' +
    '<label id="ldf-e-color-wrap" style="display:' +
    (r.mode === 'highlight' ? 'inline-flex' : 'none') +
    ';align-items:center;gap:6px;font-size:13px">颜色 <input type="color" id="ldf-e-color" value="' +
    escAttr(r.color || RULE_COLORS[0]) +
    '"></label>' +
    '<label class="ldf-cat-item" id="ldf-e-hard-wrap" style="display:' +
    (r.mode === 'filter' ? 'inline-flex' : 'none') +
    ';font-size:13px"><input type="checkbox" id="ldf-e-hard"' +
    (r.shieldable === false ? ' checked' : '') +
    '> 硬过滤（保护词也不能豁免）</label>' +
    '</div><div class="ldf-hint">过滤 = 从列表移除（可勾选硬过滤）；保护高亮 = 永不误杀并标记颜色。</div></div>' +
    '<div class="ldf-field"><label>作用域（规则在哪些页面生效）</label><div class="ldf-inline">' +
    '<div class="ldf-seg"><label><input type="radio" name="ldf-e-scope" value="global"' +
    (scope.type === 'global' ? ' checked' : '') +
    '><span>全局</span></label><label><input type="radio" name="ldf-e-scope" value="home"' +
    (scope.type === 'home' ? ' checked' : '') +
    '><span>仅首页流</span></label><label><input type="radio" name="ldf-e-scope" value="category"' +
    (scope.type === 'category' ? ' checked' : '') +
    '><span>指定板块页</span></label></div>' +
    '</div>' +
    scopeCatPicker +
    '</div>' +
    '<div class="ldf-field"><label>条件 · 所属板块（勾选后自动包含子板块）</label>' +
    catPicker('ldf-e-cat', w.categoryNames || []) +
    '</div>' +
    '<div class="ldf-field"><label>条件 · 标签</label><div class="ldf-inline"><input class="ldf-input" id="ldf-e-tagsany" style="flex:1;min-width:200px" placeholder="包含任一标签（逗号分隔），如：人工智能, 快问快答" value="' +
    escAttr((w.tagsAny || []).join(', ')) +
    '"><input class="ldf-input" id="ldf-e-tagsnone" style="flex:1;min-width:200px" placeholder="不包含标签（逗号分隔）" value="' +
    escAttr((w.tagsNone || []).join(', ')) +
    '"></div></div>' +
    '<div class="ldf-field"><label>条件 · 标题信号（留空 = 不限制）</label><div class="ldf-inline">' +
    '提问词 ≥ <input class="ldf-input ldf-num" id="ldf-e-minask" type="number" min="0" value="' +
    escAttr(w.minAsk ?? '') +
    '">' +
    '主题词 ≥ <input class="ldf-input ldf-num" id="ldf-e-minbuzz" type="number" min="0" value="' +
    escAttr(w.minBuzz ?? '') +
    '">' +
    '优质词 ≥ <input class="ldf-input ldf-num" id="ldf-e-minshield" type="number" min="0"' +
    (shieldEnabled ? '' : ' disabled title="软过滤会跳过命中保护词的帖子，此条件不会生效"') +
    ' value="' +
    escAttr(w.minShield ?? '') +
    '">' +
    '标题长度 <input class="ldf-input ldf-num" id="ldf-e-minlen" type="number" min="0" placeholder="最小" value="' +
    escAttr(w.titleMinLen ?? '') +
    '"> ~ <input class="ldf-input ldf-num" id="ldf-e-maxlen" type="number" min="0" placeholder="最大" value="' +
    escAttr(w.titleMaxLen ?? '') +
    '">' +
    '</div><div class="ldf-hint">信号计数来自「词库」标签页中对应词库的命中数（去重后的词数）。</div>' +
    '<div class="ldf-hint" id="ldf-e-minshield-hint" style="display:' +
    (shieldEnabled ? 'none' : 'block') +
    '">软过滤会跳过命中保护词的帖子，「优质词 ≥」不会生效；请改用保护高亮或硬过滤。</div></div>' +
    '<div class="ldf-field"><label>条件 · 标题正则（每行一条，满足任意一条即可）</label><textarea class="ldf-textarea" id="ldf-e-regex" placeholder="例如：^求推荐">' +
    escHtml((w.titleRegexAny || []).join('\n')) +
    '</textarea></div>' +
    '<div class="ldf-inline"><button type="button" class="ldf-btn ldf-primary" data-act="save-rule">保存规则</button><button type="button" class="ldf-btn" data-act="cancel-rule">取消</button>' +
    (isNewRule ? '' : '<button type="button" class="ldf-btn ldf-danger" data-act="del-in-editor">删除规则</button>') +
    '</div>'
  );
}

export function renderFooter(inEditor: boolean): string {
  const cfg = getConfig();
  return (
    '<div class="ldf-modal-footer"><div class="ldf-footer-left">' +
    '<label class="ldf-cat-item"><input type="checkbox" id="ldf-f-master"' +
    (cfg.masterEnabled ? ' checked' : '') +
    '> 启用降噪</label>' +
    '<label class="ldf-cat-item" title="预览模式只淡化标记，不隐藏主题"><input type="checkbox" id="ldf-f-preview"' +
    (cfg.filterMode === 'preview' ? ' checked' : '') +
    '> 仅预览</label>' +
    '<label class="ldf-cat-item"><input type="checkbox" id="ldf-f-debug"' +
    (cfg.debug ? ' checked' : '') +
    '> 调试日志</label>' +
    '</div>' +
    (inEditor
      ? ''
      : '<div class="ldf-inline"><button type="button" class="ldf-btn" data-act="reload">刷新页面</button><button type="button" class="ldf-btn ldf-primary" data-act="close">完成</button></div>') +
    '</div>'
  );
}
