import { app } from '../context';
import { hasAnyCondition } from '../engine';
import { exportInterestShare, mergeInterestShare, resetInterestLearning, setInterestMode } from '../interest';
import { newRuleId, RULE_COLORS } from '../presets';
import { applyProfile, type ProfileId } from '../profiles';
import { resetSeenHistory, setImpressionSeconds, setSeenMode } from '../seen';
import { decodeShare, encodeShare, type SharePayload } from '../share';
import { getConfig, importJSON, resetLexicons, resetPresets } from '../store';
import type { Rule, RuleWhen } from '../types';
import { copyText, splitList, toast, trapFocus } from './common';
import {
  renderDataTab,
  renderEditor,
  renderFooter,
  renderHeader,
  renderInterestTab,
  renderLexiconsTab,
  renderRulesTab,
  renderSeenTab,
  renderTabs,
  type Tab,
} from './settings-render';

type FocusHint =
  | { kind: 'act'; act: string; rowId?: string }
  | { kind: 'tab'; tab: string }
  | { kind: 'input'; name: string; value: string }
  | { kind: 'id'; id: string };

let modal: HTMLDivElement | null = null;
let tab: Tab = 'rules';
let editing: Rule | null = null;
let isNewRule = false;
let lastFocus: HTMLElement | null = null;
let keydownAttached = false;

function captureFocusHint(): FocusHint | null {
  const active = document.activeElement as HTMLElement | null;
  if (!active || !modal?.contains(active)) return null;
  const act = active.getAttribute('data-act');
  if (act) {
    const row = active.closest<HTMLElement>('.ldf-rule-row');
    return row?.dataset.id ? { kind: 'act', act, rowId: row.dataset.id } : { kind: 'act', act };
  }
  const activeTab = active.getAttribute('data-tab');
  if (activeTab) return { kind: 'tab', tab: activeTab };
  if (active instanceof HTMLInputElement && active.name) {
    return { kind: 'input', name: active.name, value: active.value };
  }
  if (active.id) return { kind: 'id', id: active.id };
  return null;
}

function restoreFocus(hint: FocusHint | null): void {
  if (!modal) return;
  let el: HTMLElement | null = null;
  if (hint?.kind === 'act') {
    const scope = hint.rowId
      ? Array.from(modal.querySelectorAll<HTMLElement>('.ldf-rule-row')).find((r) => r.dataset.id === hint.rowId)
      : modal;
    el = scope?.querySelector<HTMLElement>(`[data-act="${hint.act}"]`) ?? null;
  } else if (hint?.kind === 'tab') {
    el = Array.from(modal.querySelectorAll<HTMLElement>('[data-tab]')).find((b) => b.dataset.tab === hint.tab) ?? null;
  } else if (hint?.kind === 'input') {
    el =
      Array.from(modal.querySelectorAll<HTMLInputElement>('input')).find(
        (i) => i.name === hint.name && i.value === hint.value,
      ) ?? null;
  } else if (hint?.kind === 'id') {
    el = modal.querySelector<HTMLElement>(`#${hint.id}`);
  }
  (el ?? modal.querySelector<HTMLElement>('.ldf-modal-close'))?.focus();
}

function onModalKeydown(e: KeyboardEvent): void {
  if (!modal?.classList.contains('ldf-open')) return;
  if (e.key === 'Escape') {
    if (editing !== null) {
      editing = null;
      isNewRule = false;
      renderBox();
    } else {
      closeSettings();
    }
    return;
  }
  trapFocus(modal, e);
}

function buildModal(): HTMLDivElement {
  if (modal) return modal;
  const el = document.createElement('div');
  el.id = 'ldf-modal';
  document.body.appendChild(el);
  el.addEventListener('click', (e) => {
    if (e.target === el) closeSettings();
  });
  modal = el;
  return el;
}

export function openSettings(startTab: Tab = 'rules'): void {
  buildModal();
  const cfg = getConfig();
  if (!cfg.onboardingDone) {
    // 主动打开设置说明用户已经在自行配置，不再弹首次引导。
    cfg.onboardingDone = true;
    app().save();
  }
  tab = startTab;
  editing = null;
  renderBox();
  if (modal && !modal.classList.contains('ldf-open')) {
    lastFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }
  modal?.classList.add('ldf-open');
  if (!keydownAttached) {
    document.addEventListener('keydown', onModalKeydown);
    keydownAttached = true;
  }
  modal?.querySelector<HTMLElement>('.ldf-modal-close')?.focus();
}

export function closeSettings(): void {
  if (modal) modal.classList.remove('ldf-open');
  if (keydownAttached) {
    document.removeEventListener('keydown', onModalKeydown);
    keydownAttached = false;
  }
  if (lastFocus && document.contains(lastFocus)) lastFocus.focus();
  lastFocus = null;
}

function refreshAll(): void {
  app().save();
  renderBox();
  window.dispatchEvent(new Event('ldf:refresh'));
}

function renderBox(): void {
  if (!modal) return;
  const inEditor = editing !== null;
  const hint = captureFocusHint();
  const scrollTop = modal.querySelector<HTMLElement>('.ldf-modal-body')?.scrollTop ?? 0;
  modal.innerHTML =
    '<div class="ldf-modal-box" role="dialog" aria-modal="true" aria-label="LinuxDo 智能降噪设置">' +
    renderHeader(inEditor, isNewRule) +
    (inEditor ? '' : renderTabs(tab)) +
    '<div class="ldf-modal-body">' +
    (inEditor
      ? renderEditor(editing!, isNewRule)
      : tab === 'rules'
        ? renderRulesTab()
        : tab === 'lexicons'
          ? renderLexiconsTab()
          : tab === 'seen'
            ? renderSeenTab()
            : tab === 'interest'
              ? renderInterestTab()
              : renderDataTab()) +
    '</div>' +
    renderFooter(inEditor) +
    '</div>';
  bindBox(inEditor);
  const body = modal.querySelector<HTMLElement>('.ldf-modal-body');
  if (body) body.scrollTop = scrollTop;
  if (modal.classList.contains('ldf-open')) restoreFocus(hint);
}

function findRule(id: string): Rule | undefined {
  return getConfig().rules.find((r) => r.id === id);
}

function bindBox(inEditor: boolean): void {
  const box = modal!;
  box.querySelectorAll('[data-act="close"]').forEach((btn) => {
    btn.addEventListener('click', closeSettings);
  });
  box.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((b) => {
    b.addEventListener('click', () => {
      tab = b.dataset.tab as Tab;
      renderBox();
    });
  });
  box.querySelector('#ldf-f-master')?.addEventListener('change', (e) => {
    getConfig().masterEnabled = (e.target as HTMLInputElement).checked;
    app().save();
    toast(`降噪总开关已${(e.target as HTMLInputElement).checked ? '启用' : '关闭'}，刷新页面后生效`);
  });
  box.querySelector('#ldf-f-debug')?.addEventListener('change', (e) => {
    getConfig().debug = (e.target as HTMLInputElement).checked;
    app().save();
  });
  box.querySelector('#ldf-f-preview')?.addEventListener('change', (e) => {
    const cfg = getConfig();
    cfg.filterMode = (e.target as HTMLInputElement).checked ? 'preview' : 'active';
    cfg.onboardingDone = true;
    app().save();
    window.dispatchEvent(new Event('ldf:refresh'));
    toast(
      cfg.filterMode === 'preview'
        ? '已切换为仅预览，刷新页面后不再隐藏主题'
        : '已切换为直接过滤，刷新页面后移除命中主题',
    );
  });
  box.querySelector('[data-act="reload"]')?.addEventListener('click', () => location.reload());
  if (inEditor) {
    bindEditor();
    return;
  }
  if (tab === 'rules') bindRulesTab();
  else if (tab === 'lexicons') bindLexiconsTab();
  else if (tab === 'seen') bindSeenTab();
  else if (tab === 'interest') bindInterestTab();
  else bindDataTab();
}

function bindRulesTab(): void {
  const box = modal!;
  box.querySelectorAll<HTMLButtonElement>('[data-act="profile"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.profile as ProfileId;
      const name = btn.querySelector('b')?.textContent || '该';
      if (!confirm(`应用「${name}」方案？会覆盖预设规则（自定义规则保留），刷新页面后生效。`)) return;
      applyProfile(getConfig(), id);
      app().save();
      renderBox();
      window.dispatchEvent(new Event('ldf:refresh'));
      toast('方案已应用，点击「刷新页面」后完全生效');
    });
  });
  box.querySelector('[data-act="add"]')?.addEventListener('click', () => {
    const hlCount = getConfig().rules.filter((r) => r.mode === 'highlight').length;
    editing = {
      id: newRuleId(),
      name: '',
      mode: 'filter',
      enabled: true,
      shieldable: true,
      scope: { type: 'global' },
      when: {},
      color: RULE_COLORS[hlCount % RULE_COLORS.length],
    };
    isNewRule = true;
    renderBox();
  });
  box.querySelector('[data-act="reset-presets"]')?.addEventListener('click', () => {
    if (!confirm('将恢复全部预设为默认状态（自定义规则保留），确定？')) return;
    resetPresets();
    app().recompile();
    renderBox();
    app().refreshCount();
    toast('预设已恢复');
  });
  box.querySelectorAll<HTMLDivElement>('.ldf-rule-row').forEach((row) => {
    const id = row.dataset.id!;
    row.querySelector('[data-act="toggle"]')?.addEventListener('change', (e) => {
      const r = findRule(id);
      if (r) {
        r.enabled = (e.target as HTMLInputElement).checked;
        app().save();
      }
    });
    row.querySelector('[data-act="edit"]')?.addEventListener('click', () => {
      const r = findRule(id);
      if (r) {
        editing = JSON.parse(JSON.stringify(r)) as Rule;
        isNewRule = false;
        renderBox();
      }
    });
    row.querySelector('[data-act="del"]')?.addEventListener('click', () => {
      const r = findRule(id);
      if (r && confirm(`删除规则「${r.name}」？`)) {
        const cfg = getConfig();
        cfg.rules = cfg.rules.filter((x) => x.id !== id);
        refreshAll();
      }
    });
    const move = (dir: number): void => {
      const cfg = getConfig();
      const i = cfg.rules.findIndex((x) => x.id === id);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= cfg.rules.length) return;
      const tmp = cfg.rules[i];
      cfg.rules[i] = cfg.rules[j];
      cfg.rules[j] = tmp;
      refreshAll();
    };
    row.querySelector('[data-act="up"]')?.addEventListener('click', () => move(-1));
    row.querySelector('[data-act="down"]')?.addEventListener('click', () => move(1));
  });
}

function bindEditor(): void {
  const box = modal!;
  const syncMinShield = (): void => {
    const mode = box.querySelector<HTMLInputElement>('input[name="ldf-e-mode"]:checked')?.value || 'filter';
    const hard = box.querySelector<HTMLInputElement>('#ldf-e-hard')?.checked === true;
    const enabled = mode === 'highlight' || hard;
    const input = box.querySelector<HTMLInputElement>('#ldf-e-minshield');
    if (input) {
      input.disabled = !enabled;
      input.title = enabled ? '' : '软过滤会跳过命中保护词的帖子，此条件不会生效';
    }
    const hint = box.querySelector<HTMLElement>('#ldf-e-minshield-hint');
    if (hint) hint.style.display = enabled ? 'none' : 'block';
  };
  box.querySelectorAll<HTMLInputElement>('input[name="ldf-e-mode"]').forEach((radio) => {
    radio.addEventListener('change', () => {
      const wrap = box.querySelector<HTMLElement>('#ldf-e-color-wrap');
      if (wrap) wrap.style.display = radio.value === 'highlight' && radio.checked ? 'inline-flex' : 'none';
      const hard = box.querySelector<HTMLElement>('#ldf-e-hard-wrap');
      if (hard) hard.style.display = radio.value === 'filter' && radio.checked ? 'inline-flex' : 'none';
      syncMinShield();
    });
  });
  box.querySelector('#ldf-e-hard')?.addEventListener('change', syncMinShield);
  box.querySelectorAll<HTMLInputElement>('input[name="ldf-e-scope"]').forEach((radio) => {
    radio.addEventListener('change', () => {
      const isCat =
        (box.querySelector<HTMLInputElement>('input[name="ldf-e-scope"]:checked')?.value || '') === 'category';
      const cats = box.querySelector<HTMLElement>('#ldf-e-scopecats');
      const home = box.querySelector<HTMLElement>('#ldf-e-includehome-wrap');
      if (cats) cats.style.display = isCat ? 'flex' : 'none';
      if (home) home.style.display = isCat ? 'inline-flex' : 'none';
    });
  });
  box.querySelector('[data-act="save-rule"]')?.addEventListener('click', saveEditor);
  box.querySelector('[data-act="cancel-rule"]')?.addEventListener('click', () => {
    editing = null;
    renderBox();
  });
  box.querySelector('[data-act="del-in-editor"]')?.addEventListener('click', () => {
    const id = editing?.id;
    if (!confirm(`删除规则「${editing?.name}」？`)) return;
    const cfg = getConfig();
    cfg.rules = cfg.rules.filter((x) => x.id !== id);
    app().recompile();
    editing = null;
    refreshAll();
  });
  syncMinShield();
}

function saveEditor(): void {
  const box = modal!;
  const name = (box.querySelector<HTMLInputElement>('#ldf-e-name')?.value || '').trim() || '未命名规则';
  const mode = (box.querySelector<HTMLInputElement>('input[name="ldf-e-mode"]:checked')?.value ||
    'filter') as Rule['mode'];
  const color = box.querySelector<HTMLInputElement>('#ldf-e-color')?.value || RULE_COLORS[0];
  const scopeType = (box.querySelector<HTMLInputElement>('input[name="ldf-e-scope"]:checked')?.value || 'global') as
    | 'global'
    | 'home'
    | 'category';
  const scopeCats = Array.from(box.querySelectorAll<HTMLInputElement>('.ldf-e-scopecat:checked')).map((i) =>
    parseInt(i.value, 10),
  );
  const includeHome = box.querySelector<HTMLInputElement>('#ldf-e-includehome')?.checked === true;

  const when: RuleWhen = {};
  const cats = Array.from(box.querySelectorAll<HTMLInputElement>('.ldf-e-cat:checked')).map((i) => i.value);
  if (cats.length) when.categoryNames = cats;
  const tagsAny = splitList(box.querySelector<HTMLInputElement>('#ldf-e-tagsany')?.value || '');
  if (tagsAny.length) when.tagsAny = tagsAny;
  const tagsNone = splitList(box.querySelector<HTMLInputElement>('#ldf-e-tagsnone')?.value || '');
  if (tagsNone.length) when.tagsNone = tagsNone;
  const num = (sel: string): number | undefined => {
    const v = box.querySelector<HTMLInputElement>(sel)?.value;
    if (v == null || v === '') return undefined;
    const n = parseInt(v, 10);
    return Number.isFinite(n) && n >= 0 ? n : undefined;
  };
  const minAsk = num('#ldf-e-minask');
  if (minAsk != null) when.minAsk = minAsk;
  const minBuzz = num('#ldf-e-minbuzz');
  if (minBuzz != null) when.minBuzz = minBuzz;
  const hard = box.querySelector<HTMLInputElement>('#ldf-e-hard')?.checked === true;
  // 软过滤会跳过命中保护词的帖子，minShield 永远不会命中；保存时直接丢弃，避免死配置。
  if (mode !== 'filter' || hard) {
    const minShield = num('#ldf-e-minshield');
    if (minShield != null) when.minShield = minShield;
  }
  const minLen = num('#ldf-e-minlen');
  if (minLen != null) when.titleMinLen = minLen;
  const maxLen = num('#ldf-e-maxlen');
  if (maxLen != null) when.titleMaxLen = maxLen;
  const regexLines = (box.querySelector<HTMLTextAreaElement>('#ldf-e-regex')?.value || '')
    .split('\n')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (regexLines.length) {
    for (const line of regexLines) {
      try {
        new RegExp(line);
      } catch (e) {
        toast(`正则无效：${line}（${(e as Error).message}）`);
        return;
      }
    }
    when.titleRegexAny = regexLines;
  }

  if (!hasAnyCondition(when)) {
    toast('请至少设置一个匹配条件');
    return;
  }
  if (scopeType === 'category' && scopeCats.length === 0 && !includeHome) {
    toast('作用域选择「指定板块页」时，至少勾选一个板块或勾选首页');
    return;
  }

  const rule: Rule = { ...editing!, name, mode, color, when };
  if (mode === 'filter' && hard) rule.shieldable = false;
  else delete rule.shieldable;
  if (scopeType === 'global') rule.scope = { type: 'global' };
  else if (scopeType === 'home') rule.scope = { type: 'home' };
  else rule.scope = { type: 'category', categoryIds: scopeCats, includeHome };

  const cfg = getConfig();
  const idx = cfg.rules.findIndex((x) => x.id === rule.id);
  if (idx >= 0) cfg.rules[idx] = rule;
  else cfg.rules.push(rule);
  app().save();
  app().recompile();
  editing = null;
  isNewRule = false;
  renderBox();
  if (rule.preset) toast('预设已修改，刷新页面后生效');
  else toast('规则已保存，刷新页面后生效');
}

function bindLexiconsTab(): void {
  const box = modal!;
  box.querySelector('[data-act="save-lex"]')?.addEventListener('click', () => {
    const cfg = getConfig();
    cfg.lexicons = {
      ask: splitList(box.querySelector<HTMLTextAreaElement>('#ldf-lex-ask')?.value || ''),
      buzz: splitList(box.querySelector<HTMLTextAreaElement>('#ldf-lex-buzz')?.value || ''),
      shield: splitList(box.querySelector<HTMLTextAreaElement>('#ldf-lex-shield')?.value || ''),
    };
    app().save();
    app().recompile();
    toast('词库已保存，刷新页面后生效');
  });
  box.querySelector('[data-act="reset-lex"]')?.addEventListener('click', () => {
    if (!confirm('恢复默认词库？当前词库修改将丢失。')) return;
    resetLexicons();
    app().recompile();
    renderBox();
    toast('词库已恢复默认');
  });
}

function bindSeenTab(): void {
  const box = modal!;
  box.querySelectorAll<HTMLInputElement>('input[name="ldf-seen-mode"]').forEach((radio) => {
    radio.addEventListener('change', () => {
      if (!radio.checked) return;
      setSeenMode(radio.value as 'off' | 'badge' | 'fold');
      renderBox();
      window.dispatchEvent(new Event('ldf:refresh'));
      toast(
        radio.value === 'off'
          ? '已关闭刷过降噪，已有记录保留'
          : radio.value === 'badge'
            ? '已切换为仅标记，不再折叠主题'
            : '已开启列表折叠，刷过的主题会从列表里收起',
      );
    });
  });
  box.querySelector<HTMLSelectElement>('#ldf-seen-seconds')?.addEventListener('change', (e) => {
    const sec = parseInt((e.target as HTMLSelectElement).value, 10);
    if (!Number.isFinite(sec)) return;
    setImpressionSeconds(sec);
    toast(`已把「刷过」判定调整为可见 ${sec} 秒`);
  });
  box.querySelector('[data-act="seen-reset"]')?.addEventListener('click', () => {
    if (!confirm('清空本地刷过记录？规则、词库和兴趣偏好不受影响。')) return;
    resetSeenHistory();
    renderBox();
    window.dispatchEvent(new Event('ldf:refresh'));
    toast('刷过记录已清空');
  });
}

function bindInterestTab(): void {
  const box = modal!;
  box.querySelectorAll<HTMLInputElement>('input[name="ldf-interest-mode"]').forEach((radio) => {
    radio.addEventListener('change', () => {
      if (!radio.checked) return;
      setInterestMode(radio.value as 'off' | 'highlight' | 'sort');
      renderBox();
      window.dispatchEvent(new Event('ldf:refresh'));
      toast(radio.value === 'off' ? '已关闭兴趣学习，已有画像保留' : '兴趣模式已更新，刷新页面后完全生效');
    });
  });
  box.querySelector('[data-act="interest-reset"]')?.addEventListener('click', () => {
    if (!confirm('清空本地兴趣学习记录？规则、词库和豁免不受影响。')) return;
    resetInterestLearning();
    renderBox();
    window.dispatchEvent(new Event('ldf:refresh'));
    toast('兴趣记录已清空');
  });
}

function bindDataTab(): void {
  const box = modal!;
  const copyArea = async (selector: string): Promise<void> => {
    const ta = box.querySelector<HTMLTextAreaElement>(selector);
    if (!ta) return;
    if (!ta.value.trim()) {
      toast('没有可复制的内容');
      return;
    }
    ta.select();
    try {
      if (document.execCommand('copy')) {
        toast('已复制到剪贴板');
        return;
      }
    } catch {
      /* fallthrough */
    }
    if (await copyText(ta.value)) toast('已复制到剪贴板');
    else toast('复制失败，请手动全选复制');
  };

  box.querySelector('[data-act="gen-share"]')?.addEventListener('click', () => {
    const cfg = getConfig();
    const payload: SharePayload = { v: 1, rules: cfg.rules, lexicons: cfg.lexicons };
    if (box.querySelector<HTMLInputElement>('#ldf-share-interest')?.checked === true) {
      payload.interest = exportInterestShare();
    }
    const ta = box.querySelector<HTMLTextAreaElement>('#ldf-share-out');
    if (ta) ta.value = encodeShare(payload);
    toast('分享码已生成');
  });
  box.querySelector('[data-act="copy-share"]')?.addEventListener('click', () => {
    void copyArea('#ldf-share-out');
  });
  box.querySelector('[data-act="import-share"]')?.addEventListener('click', () => {
    const code = box.querySelector<HTMLTextAreaElement>('#ldf-share-in')?.value || '';
    if (!code.trim()) {
      toast('请先粘贴分享码');
      return;
    }
    const decoded = decodeShare(code);
    if (!decoded.ok) {
      toast(`导入失败：${decoded.error}`);
      return;
    }
    if (!confirm('导入分享码会覆盖当前规则与词库，兴趣画像会合并。确定？')) return;
    const payload = decoded.payload;
    if (payload.rules || payload.lexicons) {
      const input: Record<string, unknown> = {};
      if (payload.rules) input.rules = payload.rules;
      if (payload.lexicons) input.lexicons = payload.lexicons;
      const r = importJSON(JSON.stringify(input));
      if (!r.ok) {
        toast(`导入失败：${r.error}`);
        return;
      }
    }
    if (payload.interest) mergeInterestShare(payload.interest);
    app().recompile();
    refreshAll();
    toast('分享码已导入，刷新页面后完全生效');
  });
  box.querySelector('[data-act="copy-export"]')?.addEventListener('click', () => {
    void copyArea('#ldf-export');
  });
  box.querySelector('[data-act="import"]')?.addEventListener('click', () => {
    const text = box.querySelector<HTMLTextAreaElement>('#ldf-import')?.value || '';
    if (!text.trim()) {
      toast('请先粘贴 JSON');
      return;
    }
    const r = importJSON(text);
    if (!r.ok) {
      toast(`导入失败：${r.error}`);
      return;
    }
    app().recompile();
    refreshAll();
    toast('配置已导入，刷新页面后生效');
  });
  box.querySelector('[data-act="save-ex"]')?.addEventListener('click', () => {
    const cfg = getConfig();
    cfg.exemptions.topicIds = splitList(box.querySelector<HTMLTextAreaElement>('#ldf-ex-ids')?.value || '')
      .map((s) => parseInt(s, 10))
      .filter((n) => Number.isFinite(n));
    cfg.exemptions.titleKeywords = splitList(box.querySelector<HTMLTextAreaElement>('#ldf-ex-words')?.value || '');
    app().save();
    toast('豁免名单已保存');
  });
  box.querySelector('[data-act="clear-ex"]')?.addEventListener('click', () => {
    const cfg = getConfig();
    cfg.exemptions = { topicIds: [], titleKeywords: [] };
    app().save();
    renderBox();
    toast('豁免已清空');
  });
}
