#!/usr/bin/env node
/**
 * Antigravity Quota MCP Server (v1.1.0)
 * Connects directly to local Antigravity 2.0 language server via ConnectRPC
 * to query 5-hour and 7-day (weekly) quotas, per-model quotas, user status,
 * and provides a self-learning quota estimation & calibration engine with
 * automatic parallel-chat noise detection.
 */

const { execSync } = require('child_process');
const http = require('http');
const https = require('https');
const readline = require('readline');
const fs = require('fs');
const path = require('path');
const os = require('os');

// Server Metadata
const SERVER_INFO = {
  name: "antigravity-quota",
  version: "2.0.0"
};

const QUOTA_APP_URI = "ui://quota/dashboard.html";

const QUOTA_DASHBOARD_HTML = `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Quota Monitor</title>
<style>
  * { box-sizing: border-box; }
  body {
    margin: 0; padding: 12px;
    background: var(--color-background-primary, #1A1B26);
    color: var(--color-text-primary, #C0CAF5);
    font-family: var(--font-sans, system-ui, -apple-system, sans-serif);
    font-size: 12.5px;
  }
  .top { display: flex; justify-content: space-between; align-items: flex-start; gap: 8px; flex-wrap: wrap; margin-bottom: 10px; }
  h1 { margin: 0; font-size: 15px; font-weight: 600; }
  .sub { font-size: 11px; color: var(--color-text-secondary, #787C99); margin-top: 2px; }
  .btn-group { display: flex; gap: 5px; flex-wrap: wrap; }
  .btn {
    border: 1px solid var(--color-border-primary, #3B4261);
    background: var(--color-background-secondary, #24283B);
    color: var(--color-text-primary, #C0CAF5);
    border-radius: 6px; padding: 5px 9px; font-size: 11.5px; cursor: pointer;
  }
  .btn:hover { border-color: #7AA2F7; }
  .btn-sm { padding: 3px 8px; font-size: 11px; }
  .btn.active { border-color: #7AA2F7; background: rgba(122,162,247,.16); color: #7AA2F7; }
  .group {
    background: var(--color-background-secondary, #24283B);
    border: 1px solid var(--color-border-primary, #2F3549);
    border-radius: 9px; padding: 10px 12px; margin-bottom: 10px;
  }
  .ghead { display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 8px; }
  .gtitle { font-weight: 600; font-size: 13px; }
  .bucket { margin-top: 7px; }
  .brow { display: flex; justify-content: space-between; font-size: 12px; margin-bottom: 4px; }
  .track { width: 100%; height: 7px; border-radius: 99px; background: rgba(255,255,255,.08); overflow: hidden; }
  .fill { height: 100%; border-radius: 99px; transition: width .25s ease; }
  .ok { background: #9ECE6A; }
  .warn { background: #E0AF68; }
  .crit { background: #F7768E; }
  .muted { color: var(--color-text-secondary, #787C99); font-size: 11px; }
  .stats { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 7px; }
  .pill { background: rgba(122,162,247,.14); color: #7AA2F7; padding: 2px 8px; border-radius: 99px; font-size: 11px; }
  .pill.claude { background: rgba(187,154,247,.16); color: #BB9AF7; }
  .pill.ok { background: rgba(158,206,106,.16); color: #9ECE6A; }
  .chart-box { margin-top: 8px; background: rgba(0,0,0,.18); border: 1px solid rgba(255,255,255,.06); border-radius: 7px; padding: 8px; }
  .chart-svg { width: 100%; height: auto; display: block; }
  .legend { display: flex; gap: 12px; align-items: center; flex-wrap: wrap; margin-top: 6px; font-size: 11px; color: var(--color-text-secondary, #787C99); }
  .sw { display: inline-block; width: 10px; height: 10px; border-radius: 2px; margin-right: 4px; vertical-align: middle; }
  .mrow { display: flex; justify-content: space-between; padding: 5px 0; border-bottom: 1px solid rgba(255,255,255,.06); font-size: 11.5px; gap: 8px; }
  .mrow:last-child { border-bottom: none; }
</style>
</head>
<body>
  <div class="top">
    <div>
      <h1>Quota Monitor <span class="pill">v2.0</span></h1>
      <div class="sub" id="meta">Lade Live-Quota & Verlauf (0 LLM-Tokens)...</div>
    </div>
    <div class="btn-group">
      <button class="btn btn-sm active" id="provGemini">Gemini</button>
      <button class="btn btn-sm" id="provClaude">Claude</button>
      <button class="btn btn-sm" id="btnModels">Modelle</button>
      <button class="btn btn-sm" id="btnRefresh">Aktualisieren</button>
    </div>
  </div>
  <div id="groups"></div>
  <div id="historyCard" class="group"></div>
  <div id="models" class="group" style="display:none;"></div>
  <div id="calib"></div>
<script>
(function () {
  let nextId = 2;
  const pending = new Map();
  let receivedResult = false;
  let lastSummary = null;
  let lastHistory = null;
  let provider = 'gemini';
  let activeTab = '10m';

  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

  function applyVars(vars) {
    if (!vars || typeof vars !== 'object') return;
    for (const [k, v] of Object.entries(vars)) {
      if (v) document.documentElement.style.setProperty(k, String(v));
    }
  }

  function rpcRequest(method, params) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      window.parent.postMessage({ jsonrpc: '2.0', id, method, params }, '*');
      setTimeout(() => { if (pending.has(id)) { pending.delete(id); reject(new Error('Timeout')); } }, 15000);
    });
  }

  function callTool(name, args) {
    return rpcRequest('tools/call', { name, arguments: args || {} }).then(res => {
      if (res && res.structuredContent) return res.structuredContent;
      const txt = res && res.content && res.content[0] && res.content[0].text;
      return txt ? JSON.parse(txt) : res;
    });
  }

  function barClass(frac) {
    if (frac <= 0.2) return 'crit';
    if (frac <= 0.45) return 'warn';
    return 'ok';
  }

  function buildBarSvg(items, cfg) {
    const W = 600, H = 168, padL = 34, padR = 10, padT = 14, padB = 24;
    const plotW = W - padL - padR, plotH = H - padT - padB;
    const rawMax = Math.max(1, ...items.map(it => Math.max(it.v1 || 0, it.v2 || 0)));
    const maxV = rawMax <= 5 ? 5 : (rawMax <= 10 ? 10 : (rawMax <= 25 ? 25 : (rawMax <= 50 ? 50 : 100)));
    const n = Math.max(1, items.length);
    const step = plotW / n;

    let svg = '<svg class="chart-svg" viewBox="0 0 ' + W + ' ' + H + '">';
    for (let gi = 0; gi <= 2; gi++) {
      const y = padT + plotH * (gi / 2);
      const val = Math.round(maxV * (1 - gi / 2));
      svg += '<line x1="' + padL + '" y1="' + y.toFixed(1) + '" x2="' + (W - padR) + '" y2="' + y.toFixed(1) + '" stroke="rgba(255,255,255,0.08)" stroke-width="1" />';
      svg += '<text x="' + (padL - 5) + '" y="' + (y + 3).toFixed(1) + '" text-anchor="end" fill="#787C99" font-size="9.5">' + val + '%</text>';
    }

    const labelEvery = n > 30 ? 6 : (n > 14 ? 4 : 1);
    items.forEach((it, idx) => {
      const cx = padL + idx * step;
      if (cfg.compare) {
        const bw = Math.max(6, Math.min(22, step * 0.34));
        const gap = 3;
        const x2 = cx + step * 0.5 - bw - gap * 0.5;
        const x1 = cx + step * 0.5 + gap * 0.5;
        const h2 = Math.max(it.v2 > 0 ? 2 : 0, (Math.min(maxV, it.v2 || 0) / maxV) * plotH);
        const h1 = Math.max(it.v1 > 0 ? 2 : 0, (Math.min(maxV, it.v1 || 0) / maxV) * plotH);
        svg += '<rect x="' + x2.toFixed(1) + '" y="' + (padT + plotH - h2).toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + h2.toFixed(1) + '" rx="2" fill="rgba(120,124,153,0.35)" stroke="#787C99" stroke-width="1"><title>' + esc(it.tipPrev || (it.label + ' Vorwoche: ' + it.v2 + '%')) + '</title></rect>';
        svg += '<rect x="' + x1.toFixed(1) + '" y="' + (padT + plotH - h1).toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + h1.toFixed(1) + '" rx="2" fill="' + cfg.color + '"><title>' + esc(it.tipCur || (it.label + ' Aktuell: ' + it.v1 + '%')) + '</title></rect>';
      } else {
        const bw = Math.max(2, step * 0.72);
        const bx = cx + (step - bw) / 2;
        const h1 = Math.max(it.v1 > 0 ? 2 : 0, (Math.min(maxV, it.v1 || 0) / maxV) * plotH);
        svg += '<rect x="' + bx.toFixed(1) + '" y="' + (padT + plotH - h1).toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + h1.toFixed(1) + '" rx="1.5" fill="' + cfg.color + '" opacity="' + (it.v1 > 0 ? '0.92' : '0.2') + '"><title>' + esc(it.tip || (it.label + ': ' + it.v1 + '%')) + '</title></rect>';
      }
      if (idx % labelEvery === 0 || idx === n - 1) {
        svg += '<text x="' + (cx + step / 2).toFixed(1) + '" y="' + (H - 6) + '" text-anchor="middle" fill="#787C99" font-size="9.5">' + esc(it.label) + '</text>';
      }
    });
    svg += '</svg>';
    return svg;
  }

  function renderAll() {
    renderSummaryOnly();
    renderHistoryCard();
  }

  function renderSummaryOnly() {
    const data = lastSummary;
    if (!data) return;
    const groups = data.groups || [];
    const h = lastHistory || {};
    const br = h.burnRate || {};
    const colorCls = provider === 'claude' ? 'claude' : '';
    const rate5h = provider === 'claude' ? br.claude5hPerHour : br.gemini5hPerHour;
    const eta5h = provider === 'claude' ? br.claude5hEtaHours : br.gemini5hEtaHours;
    const rateDay = provider === 'claude' ? br.claudeWeeklyPerDay : br.geminiWeeklyPerDay;

    document.getElementById('meta').textContent =
      'Live · ' + (h.sampleCount || 0) + ' Messpunkte (10-Min-Takt)' +
      (h.trackingSince ? (' seit ' + new Date(h.trackingSince).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })) : '') +
      ' · ' + new Date().toLocaleTimeString('de-DE');

    document.getElementById('groups').innerHTML = groups.map(g => {
      const bucketsHtml = (g.buckets || []).map(b => {
        const pct = Math.max(0, Math.min(100, Math.round((b.remainingFraction ?? 0) * 100)));
        return '<div class="bucket"><div class="brow"><span>' + esc(b.displayName || b.window || b.bucketId) + '</span>' +
          '<span><strong>' + esc(b.remainingPercent) + '</strong> <span class="muted">(' + esc(b.timeRemaining || '') + ')</span></span></div>' +
          '<div class="track"><div class="fill ' + barClass(b.remainingFraction ?? 0) + '" style="width:' + pct + '%"></div></div></div>';
      }).join('');
      return '<div class="group"><div class="ghead"><span class="gtitle">' + esc(g.groupName) + '</span>' +
        '<span class="muted">' + esc(g.description || '') + '</span></div>' + bucketsHtml + '</div>';
    }).join('') +
    '<div class="group"><div class="ghead"><span class="gtitle">Prognose & Burn-Rate (' + (provider === 'claude' ? 'Claude' : 'Gemini') + ')</span></div>' +
    '<div class="stats">' +
    '<span class="pill ' + colorCls + '">5h-Tempo: ' + (rate5h !== undefined && rate5h !== null ? esc(rate5h) + '% / Std' : '0% / Std') + '</span>' +
    '<span class="pill ' + colorCls + '">5h-Restzeit: ' + (eta5h ? ('~' + esc(eta5h) + ' Std') : 'stabil') + '</span>' +
    '<span class="pill ' + colorCls + '">Tagesschnitt (Woche): ' + (rateDay !== undefined && rateDay !== null ? esc(rateDay) + '% / Tag' : '0% / Tag') + '</span>' +
    '</div></div>';

    const cs = data.calibrationStats || {};
    const tasks = h.recentTasks || [];
    let calibHtml = '<div class="group"><div class="ghead"><span class="gtitle">Kalibrierung & Letzte Tasks</span></div>' +
      '<div class="stats">' +
      '<span class="pill">Samples: ' + esc(cs.totalCompletedTasks || 0) + '</span>' +
      '<span class="pill">Faktor: ' + esc(cs.globalCalibrationMultiplier ?? 1) + 'x</span>' +
      '<span class="pill">Laufend: ' + esc(data.activeTrackingsCount || 0) + '</span>' +
      '</div>';
    if (tasks.length) {
      calibHtml += '<div style="margin-top:8px;">' + tasks.map(t => (
        '<div class="mrow"><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + esc(t.taskDescription || t.taskCategory || 'Task') + '</span>' +
        '<span class="muted" style="flex-shrink:0;">5h: ' + esc(t.isolated5hUsedPercent ?? t.raw5hUsedPercent ?? '?') + '% · W: ' + esc(t.isolatedWeeklyUsedPercent ?? t.rawWeeklyUsedPercent ?? '?') + '%</span></div>'
      )).join('') + '</div>';
    }
    calibHtml += '</div>';
    document.getElementById('calib').innerHTML = calibHtml;
  }

  function renderHistoryCard() {
    const el = document.getElementById('historyCard');
    const h = lastHistory;
    if (!h) {
      el.innerHTML = '<div class="ghead"><span class="gtitle">Verlauf & Statistik</span></div><div class="muted">Lade Verlaufsdaten...</div>';
      return;
    }

    const isClaude = provider === 'claude';
    const color = isClaude ? '#BB9AF7' : '#7AA2F7';
    let tabsHtml = '<div class="btn-group">' +
      '<button class="btn btn-sm ' + (activeTab === '10m' ? 'active' : '') + '" data-tab="10m">10 Min (6h)</button>' +
      '<button class="btn btn-sm ' + (activeTab === '15m' ? 'active' : '') + '" data-tab="15m">15 Min (12h)</button>' +
      '<button class="btn btn-sm ' + (activeTab === 'week' ? 'active' : '') + '" data-tab="week">Woche vs. Vorwoche</button>' +
      '<button class="btn btn-sm ' + (activeTab === 'month' ? 'active' : '') + '" data-tab="month">Monat (30d)</button>' +
      '</div>';

    let chartHtml = '';
    let statsLine = '';
    if (activeTab === '10m' || activeTab === '15m') {
      const slots = activeTab === '10m' ? (h.slots10m || []) : (h.slots15m || []);
      const items = slots.map(s => {
        const val = isClaude ? (s.claudeUsed || 0) : (s.geminiUsed || 0);
        const rem = isClaude ? s.claudeRem5h : s.geminiRem5h;
        return { label: s.label, v1: val, tip: s.label + ': +' + val + '% verbraucht' + (rem != null ? (' (Rest: ' + rem + '%)') : '') };
      });
      const total = Number(items.reduce((a, b) => a + b.v1, 0).toFixed(1));
      const peak = Number(Math.max(0, ...items.map(x => x.v1)).toFixed(1));
      chartHtml = buildBarSvg(items, { color, compare: false });
      statsLine = 'Verbrauch 5h-Kontingent im Fenster: <strong>' + total + '%</strong> · Peak pro Slot: <strong>' + peak + '%</strong>';
    } else if (activeTab === 'week') {
      const wc = h.weekCompare || [];
      const items = wc.map(d => {
        const v1 = isClaude ? (d.currentClaude || 0) : (d.currentGemini || 0);
        const v2 = isClaude ? (d.prevClaude || 0) : (d.prevGemini || 0);
        return { label: d.day, v1, v2, tipCur: d.day + ' Diese Woche: ' + v1 + '%', tipPrev: d.day + ' Vorwoche: ' + v2 + '%' };
      });
      const wt = h.weekTotals || {};
      const curTot = isClaude ? (wt.currentWeekClaudeTotal || 0) : (wt.currentWeekGeminiTotal || 0);
      const prevTot = isClaude ? (wt.prevWeekClaudeTotal || 0) : (wt.prevWeekGeminiTotal || 0);
      chartHtml = buildBarSvg(items, { color, compare: true }) +
        '<div class="legend"><span><span class="sw" style="background:' + color + ';"></span>Diese Woche</span>' +
        '<span><span class="sw" style="background:rgba(120,124,153,0.45);border:1px solid #787C99;"></span>Vorwoche</span></div>';
      statsLine = 'Wochen-Kontingent: Diese Woche <strong>' + curTot + '%</strong> vs. Vorwoche <strong>' + prevTot + '%</strong>';
    } else {
      const md = h.month30d || [];
      const items = md.map(d => {
        const val = isClaude ? (d.claudeUsed || 0) : (d.geminiUsed || 0);
        return { label: d.label, v1: val, tip: d.date + ': ' + val + '% (Wochen-Kontingent)' };
      });
      const mt = h.monthTotals || {};
      const avg = isClaude ? (mt.avgDailyClaude || 0) : (mt.avgDailyGemini || 0);
      const peak = isClaude ? (mt.peakDayClaude || 0) : (mt.peakDayGemini || 0);
      const peakDate = isClaude ? (mt.peakDateClaude || '-') : (mt.peakDateGemini || '-');
      chartHtml = buildBarSvg(items, { color, compare: false });
      statsLine = '30-Tage-Schnitt: <strong>' + avg + '% / Tag</strong> · Peak: <strong>' + peak + '%</strong> (' + esc(peakDate) + ')';
    }

    const warmupNote = (h.sampleCount || 0) < 2
      ? '<div class="muted" style="margin-top:6px;">Aufzeichnung gerade gestartet — Sidecar speichert automatisch alle 10 Min einen neuen Messpunkt.</div>'
      : '';

    el.innerHTML = '<div class="ghead"><span class="gtitle">Verbrauch & Statistik (' + (isClaude ? 'Claude' : 'Gemini') + ')</span>' + tabsHtml + '</div>' +
      '<div class="chart-box">' + chartHtml + '</div>' +
      '<div class="muted" style="margin-top:7px;">' + statsLine + '</div>' + warmupNote;

    el.querySelectorAll('[data-tab]').forEach(btn => {
      btn.onclick = () => { activeTab = btn.getAttribute('data-tab'); renderHistoryCard(); };
    });
  }

  function showModels() {
    const el = document.getElementById('models');
    if (el.style.display === 'block') { el.style.display = 'none'; return; }
    el.style.display = 'block';
    el.innerHTML = '<div class="muted">Lade Modell-Quotas...</div>';
    callTool('get_antigravity_model_quotas', {}).then(res => {
      const ms = (res && res.models) || [];
      el.innerHTML = '<div class="ghead"><span class="gtitle">Einzelne Modelle (' + esc(ms.length) + ')</span></div>' +
        ms.map(m => '<div class="mrow"><span>' + esc(m.label || m.modelId) + '</span>' +
          '<span>' + (m.quota ? esc(m.quota.remainingPercent) + ' <span class="muted">(' + esc(m.quota.timeRemaining) + ')</span>' : '<span class="muted">n/a</span>') + '</span></div>'
        ).join('');
    }).catch(err => {
      el.innerHTML = '<div class="muted">Fehler: ' + esc(err.message) + '</div>';
    });
  }

  function loadBoth() {
    Promise.all([
      callTool('get_antigravity_quota_summary', {}).then(r => { lastSummary = r; }),
      callTool('get_quota_history', {}).then(r => { lastHistory = r; }).catch(() => {})
    ]).then(renderAll).catch(() => {});
  }

  window.addEventListener('message', ev => {
    const msg = ev.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.id && pending.has(msg.id)) {
      const h = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) h.reject(new Error(msg.error.message || 'RPC error'));
      else h.resolve(msg.result);
      return;
    }
    if (msg.method === 'ui/notifications/host-context-changed' && msg.params && msg.params.styles) {
      applyVars(msg.params.styles.variables);
    }
    if (msg.method === 'ui/notifications/tool-result' && msg.params) {
      receivedResult = true;
      const p = msg.params;
      let payload = p.structuredContent;
      if (!payload && p.content && p.content[0] && p.content[0].text) {
        try { payload = JSON.parse(p.content[0].text); } catch {}
      }
      if (payload) {
        if (payload.groups) {
          lastSummary = payload;
          callTool('get_quota_history', {}).then(r => { lastHistory = r; renderAll(); }).catch(renderAll);
        } else if (payload.slots10m) {
          lastHistory = payload;
          renderAll();
        }
      }
    }
  });

  document.getElementById('provGemini').onclick = () => {
    provider = 'gemini';
    document.getElementById('provGemini').classList.add('active');
    document.getElementById('provClaude').classList.remove('active');
    renderAll();
  };
  document.getElementById('provClaude').onclick = () => {
    provider = 'claude';
    document.getElementById('provClaude').classList.add('active');
    document.getElementById('provGemini').classList.remove('active');
    renderAll();
  };
  document.getElementById('btnRefresh').onclick = loadBoth;
  document.getElementById('btnModels').onclick = showModels;

  window.parent.postMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'ui/initialize',
    params: { appInfo: { name: 'Quota Monitor', version: '2.0.0' }, appCapabilities: {}, protocolVersion: '2025-11-21' }
  }, '*');
  pending.set(1, {
    resolve: res => {
      if (res && res.hostContext && res.hostContext.styles) applyVars(res.hostContext.styles.variables);
      window.parent.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/initialized', params: {} }, '*');
      setTimeout(() => {
        if (!receivedResult) loadBoth();
      }, 450);
    },
    reject: () => {}
  });
})();
</script>
</body>
</html>`;

const MCP_INSTRUCTIONS = `
# Antigravity Quota & Self-Learning Protocol (antigravity-quota)

1. PASSIVE vs. LARGE TASK CHECKS (Anti-Spam):
   - Small / everyday tasks: Do NOT query quota on simple questions, minor edits, or quick fixes.
   - 20-30 Prompt Cache: Once quota is checked and remaining limits are healthy (>70%), treat it as sufficient for the next 20-30 prompts without re-polling.
   - Heavy workloads: Before starting massive tasks (multi-agent workflows, deep refactors, or full repo generation), call get_antigravity_quota_summary once and give a very brief 1-2 line assessment of current limits vs. expected consumption. Warn if remaining quota is <15%.

2. ACTIVE /quota COMMAND & SELF-LEARNING CALIBRATION:
   - Whenever the user uses '/quota' or asks how much quota a plan/task will consume (e.g. "How much /quota will this plan use?"):
     a) Deep Inspection: Call get_quota_learnings() and get_antigravity_quota_summary() to inspect historical benchmarks and calibration multipliers in quota_learnings.json.
     b) Pre-Task Snapshot: Call start_quota_tracking(task_description, task_category, model_name, estimated_5h_percent, estimated_weekly_percent, planned_scope, conversation_id) to store your estimate and current quota snapshot in quota_learnings.json.
     c) Post-Task Measurement: Once the tracked task finishes, you MUST call finish_quota_tracking(tracking_id, conversation_id, actual_scope_summary) to record actual consumption.
     d) Parallel-Chat Warning: Always check parallelActivity.parallelChatsDetected in the finish_quota_tracking output and explicitly inform the user if parallel chats were active at the same time (showing both raw total drop and isolated task consumption).
`.trim();

const HISTORY_FILE = process.env.ANTIGRAVITY_QUOTA_HISTORY_FILE || path.join(os.homedir(), '.gemini', 'antigravity', 'quota_history.jsonl');
const BRAIN_DIR = path.join(os.homedir(), '.gemini', 'antigravity', 'brain');
const CENTRAL_LEARNINGS_FILE = path.join(os.homedir(), '.gemini', 'antigravity', 'quota_learnings.json');
const LOCAL_LEARNINGS_FILE = path.join(__dirname, 'quota_learnings.json');
const LEARNINGS_FILE = process.env.ANTIGRAVITY_QUOTA_LEARNINGS_FILE || (() => {
  try {
    if (!fs.existsSync(CENTRAL_LEARNINGS_FILE) && fs.existsSync(LOCAL_LEARNINGS_FILE)) {
      fs.mkdirSync(path.dirname(CENTRAL_LEARNINGS_FILE), { recursive: true });
      fs.copyFileSync(LOCAL_LEARNINGS_FILE, CENTRAL_LEARNINGS_FILE);
    }
    return CENTRAL_LEARNINGS_FILE;
  } catch {
    return LOCAL_LEARNINGS_FILE;
  }
})();

// Available MCP Tools
const TOOLS = [
  {
    name: "get_antigravity_quota_summary",
    description: "Returns the live 5-hour and 7-day (weekly) quota status for Gemini and Claude/GPT models in Antigravity 2.0, including remaining percentages, reset timestamps, human-readable countdowns, and historical calibration stats.",
    inputSchema: {
      type: "object",
      properties: {
        include_learnings: {
          type: "boolean",
          description: "Optional. Whether to include historical learning & calibration statistics in the response (default: true)."
        }
      },
      required: []
    },
    _meta: {
      ui: { resourceUri: QUOTA_APP_URI },
      "com.google.antigravity/ui": {
        entrypoints: [
          { type: "aux_pane", title: "Quota Monitor" },
          { type: "global", title: "Quota Monitor" }
        ]
      }
    }
  },
  {
    name: "get_antigravity_model_quotas",
    description: "Returns detailed live quota information for each individual AI model available in Antigravity 2.0 (Gemini 4 Argon, Gemini 3.8 Flash/Pro, Claude 3.7 Sonnet, etc.).",
    inputSchema: {
      type: "object",
      properties: {},
      required: []
    }
  },
  {
    name: "get_antigravity_user_status",
    description: "Returns Antigravity user plan status, user tier, and language server connectivity health.",
    inputSchema: {
      type: "object",
      properties: {},
      required: []
    }
  },
  {
    name: "start_quota_tracking",
    description: "Starts tracking a task or plan for self-learning quota calibration. Snapshots current live 5h & weekly quotas before execution and records the AI's estimated consumption.",
    inputSchema: {
      type: "object",
      properties: {
        task_description: {
          type: "string",
          description: "Short description of the planned task or feature."
        },
        task_category: {
          type: "string",
          enum: ["small_fix", "feature_implementation", "large_refactor", "architecture_audit", "multi_agent_swarm", "other"],
          description: "Category of the task for grouped learning statistics."
        },
        model_name: {
          type: "string",
          description: "Name of the active model (e.g. 'Gemini 4 Argon (Medium)', 'Gemini 3.8 Flash')."
        },
        estimated_5h_percent: {
          type: "number",
          description: "AI's estimated 5-hour quota consumption in percent (e.g. 4.5 for 4.5%)."
        },
        estimated_weekly_percent: {
          type: "number",
          description: "Optional. AI's estimated weekly quota consumption in percent (e.g. 1.0 for 1.0%)."
        },
        planned_scope: {
          type: "string",
          description: "Optional metrics about planned scope (e.g. '4 files, ~10 tool calls, 1 subagent')."
        },
        conversation_id: {
          type: "string",
          description: "Optional but recommended: Current Conversation ID so the server can isolate this chat's token usage from parallel chats."
        }
      },
      required: ["task_description", "model_name", "estimated_5h_percent"]
    }
  },
  {
    name: "finish_quota_tracking",
    description: "Completes an active quota tracking session after a task finishes. Measures real 5h & weekly quota delta, scans Antigravity transcript logs to detect parallel chats that ran simultaneously, calculates isolated consumption, and updates the persistent learning file (quota_learnings.json).",
    inputSchema: {
      type: "object",
      properties: {
        tracking_id: {
          type: "string",
          description: "Optional. The tracking_id returned by start_quota_tracking. If omitted, finishes the latest active session."
        },
        conversation_id: {
          type: "string",
          description: "Optional. Conversation ID of the current chat for parallel-chat isolation."
        },
        actual_scope_summary: {
          type: "string",
          description: "Optional summary of work actually performed (e.g. 'Modified 5 files, 14 tool calls')."
        }
      },
      required: []
    }
  },
  {
    name: "get_quota_learnings",
    description: "Retrieves historical quota consumption learnings, accuracy calibration factors, and past task benchmarks from quota_learnings.json. Use this when the user asks '/quota' about how much a plan or task will consume.",
    inputSchema: {
      type: "object",
      properties: {
        model_name: {
          type: "string",
          description: "Optional filter by model name."
        },
        task_category: {
          type: "string",
          description: "Optional filter by task category."
        },
        limit: {
          type: "number",
          description: "Maximum number of recent history entries to return (default: 15)."
        }
      },
      required: []
    }
  },
  {
    name: "get_quota_history",
    description: "Returns aggregated 10-minute, 15-minute, current vs. previous week, and 30-day quota consumption analytics plus burn-rate ETA from the background 10-min history collector.",
    inputSchema: {
      type: "object",
      properties: {},
      required: []
    }
  }
];

// --- Persistent Learning Store Helpers ---

function loadLearningsStore() {
  try {
    if (fs.existsSync(LEARNINGS_FILE)) {
      const content = fs.readFileSync(LEARNINGS_FILE, 'utf8');
      return JSON.parse(content);
    }
  } catch (err) {
    // Fallback to default structure if corrupted
  }
  return {
    schemaVersion: "1.1.0",
    updatedAt: new Date().toISOString(),
    activeTrackings: {},
    calibrationStats: {
      totalCompletedTasks: 0,
      cleanIsolatedTasks: 0,
      parallelAdjustedTasks: 0,
      globalCalibrationMultiplier: 1.0,
      byModel: {},
      byCategory: {}
    },
    history: []
  };
}

function saveLearningsStore(store) {
  store.updatedAt = new Date().toISOString();
  fs.writeFileSync(LEARNINGS_FILE, JSON.stringify(store, null, 2), 'utf8');
}

function recomputeCalibrationStats(store) {
  const history = store.history || [];
  const stats = {
    totalCompletedTasks: history.length,
    cleanIsolatedTasks: 0,
    parallelAdjustedTasks: 0,
    globalCalibrationMultiplier: 1.0,
    byModel: {},
    byCategory: {}
  };

  let weightedRatioSum = 0;
  let weightTotal = 0;

  for (const item of history) {
    const isClean = item.parallelActivity && !item.parallelActivity.parallelChatsDetected;
    if (isClean) {
      stats.cleanIsolatedTasks++;
    } else {
      stats.parallelAdjustedTasks++;
    }

    const weight = isClean ? 1.0 : 0.4;
    const est = item.estimated5hPercent || 0;
    const actual = item.attributed5hUsedPercent !== undefined ? item.attributed5hUsedPercent : item.raw5hUsedPercent;

    if (est > 0 && actual >= 0) {
      const ratio = actual / est;
      // Clamp extreme outliers between 0.1x and 10x
      const clampedRatio = Math.max(0.1, Math.min(10.0, ratio));
      weightedRatioSum += clampedRatio * weight;
      weightTotal += weight;
    }

    // Group by Model
    const mKey = item.modelName || "Unknown";
    if (!stats.byModel[mKey]) {
      stats.byModel[mKey] = {
        taskCount: 0,
        cleanCount: 0,
        avgEstimated5hPercent: 0,
        avgActualAttributed5hPercent: 0,
        avgRaw5hPercent: 0,
        calibrationMultiplier: 1.0,
        _estSum: 0,
        _actSum: 0,
        _rawSum: 0
      };
    }
    const mGroup = stats.byModel[mKey];
    mGroup.taskCount++;
    if (isClean) mGroup.cleanCount++;
    mGroup._estSum += est;
    mGroup._actSum += (actual || 0);
    mGroup._rawSum += (item.raw5hUsedPercent || 0);

    // Group by Category
    const cKey = item.taskCategory || "other";
    if (!stats.byCategory[cKey]) {
      stats.byCategory[cKey] = {
        taskCount: 0,
        avgActualAttributed5hPercent: 0,
        min5hPercent: null,
        max5hPercent: null,
        _actSum: 0
      };
    }
    const cGroup = stats.byCategory[cKey];
    cGroup.taskCount++;
    cGroup._actSum += (actual || 0);
    if (cGroup.min5hPercent === null || actual < cGroup.min5hPercent) cGroup.min5hPercent = Number((actual || 0).toFixed(2));
    if (cGroup.max5hPercent === null || actual > cGroup.max5hPercent) cGroup.max5hPercent = Number((actual || 0).toFixed(2));
  }

  if (weightTotal > 0) {
    stats.globalCalibrationMultiplier = Number((weightedRatioSum / weightTotal).toFixed(2));
  }

  for (const mKey of Object.keys(stats.byModel)) {
    const g = stats.byModel[mKey];
    g.avgEstimated5hPercent = Number((g._estSum / g.taskCount).toFixed(2));
    g.avgActualAttributed5hPercent = Number((g._actSum / g.taskCount).toFixed(2));
    g.avgRaw5hPercent = Number((g._rawSum / g.taskCount).toFixed(2));
    if (g._estSum > 0) {
      g.calibrationMultiplier = Number((g._actSum / g._estSum).toFixed(2));
    }
    delete g._estSum;
    delete g._actSum;
    delete g._rawSum;
  }

  for (const cKey of Object.keys(stats.byCategory)) {
    const g = stats.byCategory[cKey];
    g.avgActualAttributed5hPercent = Number((g._actSum / g.taskCount).toFixed(2));
    delete g._actSum;
  }

  store.calibrationStats = stats;
}

// --- Parallel Chat Activity Scanner ---

function scanParallelActivity(startTimeIso, endTimeIso, trackedConversationId) {
  const startMs = new Date(startTimeIso).getTime();
  const endMs = new Date(endTimeIso).getTime();

  const result = {
    parallelChatsDetected: false,
    parallelChatsCount: 0,
    trackedConversationId: trackedConversationId || null,
    thisChatTokenShare: 1.0,
    warningNote: "No parallel chat activity detected. Quota measurement is clean and isolated.",
    activeConversations: []
  };

  try {
    if (!fs.existsSync(BRAIN_DIR)) return result;
    const convDirs = fs.readdirSync(BRAIN_DIR, { withFileTypes: true });

    for (const dirent of convDirs) {
      if (!dirent.isDirectory()) continue;
      const convId = dirent.name;
      const transcriptPath = path.join(BRAIN_DIR, convId, '.system_generated', 'logs', 'transcript.jsonl');

      let stat;
      try {
        stat = fs.statSync(transcriptPath);
      } catch {
        continue;
      }

      // Skip transcripts not modified since startMs (with 5s buffer)
      if (stat.mtimeMs < startMs - 5000) continue;

      const content = fs.readFileSync(transcriptPath, 'utf8');
      const lines = content.split(/\r?\n/);

      let stepsInWindow = 0;
      let plannerResponsesInWindow = 0;
      let inputTokens = 0;
      let outputTokens = 0;
      let cacheReadTokens = 0;

      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const step = JSON.parse(line);
          if (!step.created_at) continue;
          const stepMs = new Date(step.created_at).getTime();
          if (stepMs >= startMs - 2000 && stepMs <= endMs + 2000) {
            stepsInWindow++;
            if (step.type === 'PLANNER_RESPONSE') {
              plannerResponsesInWindow++;
              inputTokens += (Number(step.input_tokens) || 0);
              outputTokens += (Number(step.output_tokens) || 0);
              cacheReadTokens += (Number(step.cache_read_tokens) || 0);
            }
          }
        } catch {
          // Ignore malformed jsonl line
        }
      }

      if (stepsInWindow > 0) {
        // Weighted cost approximation: output tokens ~4x input, cache_read ~0.1x input
        const weightedTokenLoad = Math.round(inputTokens + (outputTokens * 4) + (cacheReadTokens * 0.1));
        result.activeConversations.push({
          conversationId: convId,
          isTrackedChat: trackedConversationId ? (convId === trackedConversationId) : null,
          stepsInWindow,
          plannerResponsesInWindow,
          inputTokens,
          outputTokens,
          cacheReadTokens,
          weightedTokenLoad
        });
      }
    }

    // Determine parallel activity
    if (result.activeConversations.length > 0) {
      // If trackedConversationId wasn't passed, assume the one with highest activity or sole active is the tracked chat
      let targetConv = null;
      if (trackedConversationId) {
        targetConv = result.activeConversations.find(c => c.conversationId === trackedConversationId);
      }
      if (!targetConv && result.activeConversations.length === 1) {
        targetConv = result.activeConversations[0];
        targetConv.isTrackedChat = true;
        result.trackedConversationId = targetConv.conversationId;
      }

      const otherChats = result.activeConversations.filter(c => targetConv ? c.conversationId !== targetConv.conversationId : true);

      if (targetConv && otherChats.length > 0) {
        result.parallelChatsDetected = true;
        result.parallelChatsCount = otherChats.length;

        const totalWeighted = result.activeConversations.reduce((acc, c) => acc + c.weightedTokenLoad, 0);
        const totalSteps = result.activeConversations.reduce((acc, c) => acc + c.stepsInWindow, 0);

        if (totalWeighted > 0 && targetConv.weightedTokenLoad > 0) {
          result.thisChatTokenShare = Number((targetConv.weightedTokenLoad / totalWeighted).toFixed(3));
        } else if (totalSteps > 0) {
          result.thisChatTokenShare = Number((targetConv.stepsInWindow / totalSteps).toFixed(3));
        }

        const otherSharePct = ((1 - result.thisChatTokenShare) * 100).toFixed(1);
        result.warningNote = `⚠️ PARALLEL CHAT ACTIVITY DETECTED: ${otherChats.length} other chat(s) ran simultaneously during this task window and accounted for ~${otherSharePct}% of the token load. Raw quota drop includes their consumption!`;
      } else if (!targetConv && result.activeConversations.length > 1) {
        result.parallelChatsDetected = true;
        result.parallelChatsCount = result.activeConversations.length - 1;
        result.thisChatTokenShare = Number((1 / result.activeConversations.length).toFixed(3));
        result.warningNote = `⚠️ PARALLEL CHAT ACTIVITY DETECTED: ${result.activeConversations.length} chats were active simultaneously (no specific conversation_id was passed to isolate exact share).`;
      }
    }
  } catch (err) {
    result.scanError = err.message;
  }

  return result;
}

// --- ConnectRPC Language Server Discovery (Antigravity v2.34+ Sidecar Env + Legacy Fallback) ---

let cachedSession = null;

function discoverLanguageServerCandidates() {
  const candidates = [];

  // 1. Official Antigravity v2.34+ Sidecar / Managed Environment Path (0ms, zero subprocesses!)
  const envAddr = String(process.env.ANTIGRAVITY_LS_ADDRESS || '').trim();
  const envCsrf = String(process.env.ANTIGRAVITY_CSRF_TOKEN || '').trim();
  if (envAddr) {
    const m = envAddr.match(/:(\d+)\s*$/);
    if (m) {
      const port = parseInt(m[1], 10);
      const preferredScheme = /^https:/i.test(envAddr) ? 'https' : 'http';
      const altScheme = preferredScheme === 'https' ? 'http' : 'https';
      if (port > 0) {
        candidates.push({ scheme: preferredScheme, port, csrf: envCsrf, pid: 'sidecar-env' });
        candidates.push({ scheme: altScheme, port, csrf: envCsrf, pid: 'sidecar-env' });
      }
    }
  }

  if (candidates.length > 0) {
    return candidates;
  }

  // 2. Legacy Fallback (< v2.34) with locale-independent 0.0.0.0:0 listener matching
  try {
    const psCmd = "Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'language_server*' } | Select-Object ProcessId, CommandLine | ConvertTo-Json -Compress";
    const psOut = execSync(`powershell -NoProfile -NonInteractive -Command "${psCmd}"`, { encoding: 'utf8', timeout: 4000, windowsHide: true });
    const netOut = execSync('netstat.exe -ano -p tcp', { encoding: 'utf8', timeout: 3000, windowsHide: true });

    const portsByPid = new Map();
    for (const line of netOut.split(/\r?\n/)) {
      const m = line.match(/^\s*TCP\s+127\.0\.0\.1:(\d+)\s+0\.0\.0\.0:0\s+\S+\s+(\d+)\s*$/i);
      if (m) {
        const port = parseInt(m[1], 10);
        const pid = parseInt(m[2], 10);
        if (!portsByPid.has(pid)) portsByPid.set(pid, []);
        portsByPid.get(pid).push(port);
      }
    }

    let procs = JSON.parse(psOut);
    if (!Array.isArray(procs)) procs = [procs];
    for (const p of procs) {
      if (!p || !p.CommandLine) continue;
      const csrfMatch = String(p.CommandLine).match(/--csrf_token\s+([^\s"]+)/);
      const csrf = csrfMatch ? csrfMatch[1] : envCsrf;
      if (!csrf) continue;
      const ports = portsByPid.get(Number(p.ProcessId)) || [];
      for (const port of ports) {
        candidates.push({ scheme: 'http', port, csrf, pid: p.ProcessId });
        candidates.push({ scheme: 'https', port, csrf, pid: p.ProcessId });
      }
    }
  } catch (err) {
    // Fallback discovery unavailable
  }

  return candidates;
}

function postRpc(sessionOrPort, csrfOrMethodPath, maybeMethodPath) {
  let scheme = 'https';
  let port;
  let csrf;
  let methodPath;

  if (typeof sessionOrPort === 'object' && sessionOrPort !== null) {
    scheme = sessionOrPort.scheme || 'http';
    port = sessionOrPort.port;
    csrf = sessionOrPort.csrf || '';
    methodPath = csrfOrMethodPath;
  } else {
    port = sessionOrPort;
    csrf = csrfOrMethodPath || '';
    methodPath = maybeMethodPath;
    if (cachedSession && cachedSession.port === port && cachedSession.scheme) {
      scheme = cachedSession.scheme;
    }
  }

  const transport = scheme === 'https' ? https : http;
  const payload = JSON.stringify({ metadata: { ideName: 'antigravity', extensionName: 'antigravity', locale: 'de' } });
  const headers = {
    'Content-Type': 'application/json',
    'Connect-Protocol-Version': '1',
    'Content-Length': Buffer.byteLength(payload)
  };
  if (csrf) {
    headers['x-codeium-csrf-token'] = csrf;
  }

  return new Promise((resolve) => {
    const opts = {
      hostname: '127.0.0.1',
      port,
      path: methodPath,
      method: 'POST',
      headers,
      timeout: 3000
    };
    if (scheme === 'https') {
      opts.rejectUnauthorized = false;
    }
    const req = transport.request(opts, (res) => {
      let body = '';
      res.on('data', d => body += d);
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', (e) => resolve({ error: e.message }));
    req.on('timeout', () => { req.destroy(); resolve({ error: 'timeout' }); });
    req.write(payload);
    req.end();
  });
}

async function getConnectedSession() {
  if (cachedSession && Date.now() - cachedSession.ts < 30000) {
    const check = await postRpc(cachedSession, '/exa.language_server_pb.LanguageServerService/GetUserStatus');
    if (check.status === 200) {
      return cachedSession;
    }
    cachedSession = null;
  }

  const candidates = discoverLanguageServerCandidates();
  if (candidates.length === 0) {
    throw new Error(
      "Antigravity Language Server environment not found (ANTIGRAVITY_LS_ADDRESS is unset). Ensure the 'antigravity-quota/quota_server' Sidecar is enabled in ~/.gemini/config/config.json."
    );
  }

  for (const cand of candidates) {
    const u = await postRpc(cand, '/exa.language_server_pb.LanguageServerService/GetUserStatus');
    if (u.status === 200) {
      cachedSession = { ...cand, ts: Date.now() };
      return cachedSession;
    }
  }

  throw new Error(`Could not connect to Antigravity ConnectRPC across ${candidates.length} candidate endpoint(s).`);
}

function formatPercent(fraction) {
  if (fraction === undefined || fraction === null) return "N/A";
  return `${(fraction * 100).toFixed(1)}%`;
}

function formatTimeRemaining(isoDate) {
  if (!isoDate) return "N/A";
  const target = new Date(isoDate).getTime();
  const now = Date.now();
  const diffMs = target - now;
  if (diffMs <= 0) return "Jetzt fällig (Verfügbar)";

  const diffMinutes = Math.floor(diffMs / (1000 * 60));
  const days = Math.floor(diffMinutes / (60 * 24));
  const hours = Math.floor((diffMinutes % (60 * 24)) / 60);
  const mins = diffMinutes % 60;

  const parts = [];
  if (days > 0) parts.push(`${days}d`);
  if (hours > 0 || days > 0) parts.push(`${hours}h`);
  parts.push(`${mins}m`);
  return parts.join(' ');
}

function extractFlatBuckets(groups) {
  const map = {};
  for (const g of groups || []) {
    for (const b of g.buckets || []) {
      if (b.bucketId) {
        map[b.bucketId] = {
          remainingFraction: b.remainingFraction ?? 0,
          remainingPercent: Number(((b.remainingFraction ?? 0) * 100).toFixed(2)),
          resetTime: b.resetTime || null,
          disabled: b.disabled || false
        };
      }
    }
  }
  return map;
}

// --- Persistent 10-Minute Quota History & Analytics ---
let lastHistorySample = null;
let lastHistoryPruneAt = 0;

function loadHistorySamples() {
  if (!fs.existsSync(HISTORY_FILE)) return [];
  try {
    const lines = fs.readFileSync(HISTORY_FILE, 'utf8').split('\n');
    const out = [];
    for (const line of lines) {
      const t = line.trim();
      if (!t) continue;
      try {
        const obj = JSON.parse(t);
        if (obj && typeof obj.ts === 'number') out.push(obj);
      } catch {}
    }
    out.sort((a, b) => a.ts - b.ts);
    if (out.length > 0) lastHistorySample = out[out.length - 1];
    return out;
  } catch {
    return [];
  }
}

function appendHistorySnapshot(groups, force = false) {
  try {
    if (!lastHistorySample && fs.existsSync(HISTORY_FILE)) {
      loadHistorySamples();
    }
    const flat = extractFlatBuckets(groups);
    const now = Date.now();
    const rec = {
      ts: now,
      t: new Date(now).toISOString(),
      g5: flat['gemini-5h'] ? flat['gemini-5h'].remainingPercent : null,
      gw: flat['gemini-weekly'] ? flat['gemini-weekly'].remainingPercent : null,
      c5: flat['3p-5h'] ? flat['3p-5h'].remainingPercent : null,
      cw: flat['3p-weekly'] ? flat['3p-weekly'].remainingPercent : null,
      g5r: flat['gemini-5h']?.resetTime || null,
      gwr: flat['gemini-weekly']?.resetTime || null,
      c5r: flat['3p-5h']?.resetTime || null,
      cwr: flat['3p-weekly']?.resetTime || null
    };

    const prev = lastHistorySample;
    const ageMs = prev ? (now - prev.ts) : Infinity;
    const maxDiff = prev
      ? Math.max(
          Math.abs((prev.g5 ?? 0) - (rec.g5 ?? 0)),
          Math.abs((prev.gw ?? 0) - (rec.gw ?? 0)),
          Math.abs((prev.c5 ?? 0) - (rec.c5 ?? 0)),
          Math.abs((prev.cw ?? 0) - (rec.cw ?? 0))
        )
      : 100;

    if (!force && prev && ageMs < 510000 && !(ageMs >= 120000 && maxDiff >= 0.5)) {
      return false;
    }

    fs.mkdirSync(path.dirname(HISTORY_FILE), { recursive: true });
    fs.appendFileSync(HISTORY_FILE, JSON.stringify(rec) + '\n', 'utf8');
    lastHistorySample = rec;

    if (now - lastHistoryPruneAt > 86400000) {
      lastHistoryPruneAt = now;
      const cutoff = now - 90 * 86400000;
      const all = loadHistorySamples();
      const kept = all.filter(s => s.ts >= cutoff);
      if (kept.length < all.length) {
        fs.writeFileSync(HISTORY_FILE, kept.map(s => JSON.stringify(s)).join('\n') + (kept.length ? '\n' : ''), 'utf8');
      }
    }
    return true;
  } catch {
    return false;
  }
}

async function sampleHistoryQuietly(force = true) {
  try {
    const session = await getConnectedSession();
    const res = await postRpc(session.port, session.csrf, '/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary');
    if (res.status !== 200) return false;
    const raw = JSON.parse(res.body);
    const groups = raw?.response?.groups || [];
    return appendHistorySnapshot(groups, force);
  } catch {
    return false;
  }
}

function calcResetSafeDelta(prevVal, curVal, prevReset, curReset) {
  if (prevVal === null || prevVal === undefined || curVal === null || curVal === undefined) return 0;
  let d = 0;
  if (!prevReset || !curReset || prevReset === curReset) {
    d = prevVal > curVal ? (prevVal - curVal) : 0;
  } else {
    d = curVal < 100 ? (100 - curVal) : 0;
  }
  return Math.min(100, Math.max(0, Number(d.toFixed(2))));
}

function localDateKey(ms) {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function hhmm(ms) {
  const d = new Date(ms);
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}

// --- Tool Implementations ---

async function toolGetQuotaSummary(args = {}) {
  const session = await getConnectedSession();
  const res = await postRpc(session.port, session.csrf, '/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary');
  if (res.status !== 200) {
    throw new Error(`RPC RetrieveUserQuotaSummary failed with HTTP ${res.status}: ${res.body}`);
  }

  const raw = JSON.parse(res.body);
  const groups = raw?.response?.groups || [];
  appendHistorySnapshot(groups, false);

  const summary = groups.map(g => {
    const buckets = (g.buckets || []).map(b => ({
      bucketId: b.bucketId,
      window: b.window,
      displayName: b.displayName,
      remainingPercent: formatPercent(b.remainingFraction),
      remainingFraction: b.remainingFraction,
      resetTime: b.resetTime,
      timeRemaining: formatTimeRemaining(b.resetTime),
      disabled: b.disabled || false,
      description: b.description || ""
    }));

    return {
      groupName: g.displayName,
      description: g.description,
      buckets
    };
  });

  const result = {
    success: true,
    serverPid: session.pid,
    groups: summary
  };

  if (args.include_learnings !== false) {
    const store = loadLearningsStore();
    result.calibrationStats = store.calibrationStats;
    result.activeTrackingsCount = Object.keys(store.activeTrackings || {}).length;
  }

  return result;
}

async function toolGetModelQuotas() {
  const session = await getConnectedSession();
  const res = await postRpc(session.port, session.csrf, '/exa.language_server_pb.LanguageServerService/GetCascadeModelConfigData');
  if (res.status !== 200) {
    throw new Error(`RPC GetCascadeModelConfigData failed with HTTP ${res.status}: ${res.body}`);
  }

  const raw = JSON.parse(res.body);
  const models = (raw?.clientModelConfigs || []).map(m => ({
    modelId: m.modelId,
    label: m.label,
    isRecommended: m.isRecommended || false,
    tagTitle: m.tagTitle || null,
    quota: m.quotaInfo ? {
      remainingPercent: formatPercent(m.quotaInfo.remainingFraction),
      remainingFraction: m.quotaInfo.remainingFraction,
      resetTime: m.quotaInfo.resetTime,
      timeRemaining: formatTimeRemaining(m.quotaInfo.resetTime)
    } : null,
    allowedTiers: m.allowedTiers || []
  }));

  return {
    success: true,
    serverPid: session.pid,
    modelCount: models.length,
    models
  };
}

async function toolGetUserStatus() {
  const session = await getConnectedSession();
  const res = await postRpc(session.port, session.csrf, '/exa.language_server_pb.LanguageServerService/GetUserStatus');
  if (res.status !== 200) {
    throw new Error(`RPC GetUserStatus failed with HTTP ${res.status}: ${res.body}`);
  }

  const raw = JSON.parse(res.body);
  return {
    success: true,
    serverPid: session.pid,
    userStatus: raw?.userStatus || {},
    userTier: raw?.userTier || "UNKNOWN",
    planStatus: raw?.planStatus || {}
  };
}

async function toolStartQuotaTracking(args) {
  const session = await getConnectedSession();
  const res = await postRpc(session.port, session.csrf, '/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary');
  if (res.status !== 200) {
    throw new Error(`RPC RetrieveUserQuotaSummary failed with HTTP ${res.status}`);
  }

  const raw = JSON.parse(res.body);
  const buckets = extractFlatBuckets(raw?.response?.groups || []);
  const store = loadLearningsStore();

  const trackingId = `trk_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const startTime = new Date().toISOString();

  const isClaudeOrGpt = /claude|sonnet|opus|gpt/i.test(args.model_name || "");
  const primary5hBucketId = isClaudeOrGpt ? "3p-5h" : "gemini-5h";
  const primaryWeeklyBucketId = isClaudeOrGpt ? "3p-weekly" : "gemini-weekly";

  const trackingRecord = {
    trackingId,
    startTime,
    conversationId: args.conversation_id || null,
    taskDescription: args.task_description,
    taskCategory: args.task_category || "other",
    modelName: args.model_name,
    plannedScope: args.planned_scope || null,
    estimated5hPercent: Number(args.estimated_5h_percent),
    estimatedWeeklyPercent: args.estimated_weekly_percent !== undefined ? Number(args.estimated_weekly_percent) : null,
    primary5hBucketId,
    primaryWeeklyBucketId,
    startSnapshots: buckets
  };

  store.activeTrackings[trackingId] = trackingRecord;
  saveLearningsStore(store);

  const modelStats = store.calibrationStats?.byModel?.[args.model_name] || null;
  const categoryStats = store.calibrationStats?.byCategory?.[trackingRecord.taskCategory] || null;

  return {
    success: true,
    message: "Quota tracking started. Call finish_quota_tracking once the task is completed to record real consumption.",
    trackingId,
    startTime,
    currentQuotaSnapshot: {
      bucket5h: buckets[primary5hBucketId] || null,
      bucketWeekly: buckets[primaryWeeklyBucketId] || null
    },
    aiEstimate: {
      estimated5hPercent: trackingRecord.estimated5hPercent,
      estimatedWeeklyPercent: trackingRecord.estimatedWeeklyPercent
    },
    historicalCalibrationHint: {
      globalCalibrationMultiplier: store.calibrationStats?.globalCalibrationMultiplier || 1.0,
      modelHistoricalStats: modelStats,
      categoryHistoricalStats: categoryStats
    }
  };
}

async function toolFinishQuotaTracking(args = {}) {
  const store = loadLearningsStore();
  const activeIds = Object.keys(store.activeTrackings || {});
  if (activeIds.length === 0) {
    throw new Error("No active quota tracking session found. Call start_quota_tracking before starting a task.");
  }

  let targetId = args.tracking_id;
  if (!targetId || !store.activeTrackings[targetId]) {
    if (args.conversation_id) {
      const matching = activeIds.filter(id => store.activeTrackings[id].conversationId === args.conversation_id);
      if (matching.length > 0) targetId = matching[matching.length - 1];
    }
    if (!targetId) {
      targetId = activeIds[activeIds.length - 1];
    }
  }

  const tracking = store.activeTrackings[targetId];
  const endTime = new Date().toISOString();

  const session = await getConnectedSession();
  const res = await postRpc(session.port, session.csrf, '/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary');
  if (res.status !== 200) {
    throw new Error(`RPC RetrieveUserQuotaSummary failed with HTTP ${res.status}`);
  }

  const raw = JSON.parse(res.body);
  const endBuckets = extractFlatBuckets(raw?.response?.groups || []);

  const b5hStart = tracking.startSnapshots?.[tracking.primary5hBucketId];
  const b5hEnd = endBuckets?.[tracking.primary5hBucketId];
  const bWeeklyStart = tracking.startSnapshots?.[tracking.primaryWeeklyBucketId];
  const bWeeklyEnd = endBuckets?.[tracking.primaryWeeklyBucketId];

  let raw5hUsedPercent = 0;
  let windowResetOccurred = false;
  if (b5hStart && b5hEnd) {
    if (b5hEnd.remainingPercent > b5hStart.remainingPercent + 0.5) {
      // Quota window reset occurred during execution
      windowResetOccurred = true;
      raw5hUsedPercent = Number((100 - b5hEnd.remainingPercent).toFixed(2));
    } else {
      raw5hUsedPercent = Number(Math.max(0, b5hStart.remainingPercent - b5hEnd.remainingPercent).toFixed(2));
    }
  }

  let rawWeeklyUsedPercent = 0;
  if (bWeeklyStart && bWeeklyEnd) {
    if (bWeeklyEnd.remainingPercent <= bWeeklyStart.remainingPercent) {
      rawWeeklyUsedPercent = Number(Math.max(0, bWeeklyStart.remainingPercent - bWeeklyEnd.remainingPercent).toFixed(2));
    }
  }

  const convId = args.conversation_id || tracking.conversationId || null;
  const parallelActivity = scanParallelActivity(tracking.startTime, endTime, convId);

  const attributed5hUsedPercent = Number((raw5hUsedPercent * parallelActivity.thisChatTokenShare).toFixed(2));
  const parallelNoise5hPercent = Number(Math.max(0, raw5hUsedPercent - attributed5hUsedPercent).toFixed(2));
  const estimationError5hPercent = Number((attributed5hUsedPercent - tracking.estimated5hPercent).toFixed(2));

  const durationSeconds = Math.round((new Date(endTime).getTime() - new Date(tracking.startTime).getTime()) / 1000);

  const completedEntry = {
    trackingId: targetId,
    startTime: tracking.startTime,
    endTime,
    durationSeconds,
    conversationId: convId,
    taskDescription: tracking.taskDescription,
    taskCategory: tracking.taskCategory,
    modelName: tracking.modelName,
    plannedScope: tracking.plannedScope,
    actualScopeSummary: args.actual_scope_summary || null,
    estimated5hPercent: tracking.estimated5hPercent,
    estimatedWeeklyPercent: tracking.estimatedWeeklyPercent,
    raw5hUsedPercent,
    attributed5hUsedPercent,
    parallelNoise5hPercent,
    rawWeeklyUsedPercent,
    estimationError5hPercent,
    windowResetOccurred,
    dataQuality: parallelActivity.parallelChatsDetected ? "parallel_adjusted" : "clean_isolated",
    parallelActivity: {
      parallelChatsDetected: parallelActivity.parallelChatsDetected,
      parallelChatsCount: parallelActivity.parallelChatsCount,
      thisChatTokenShare: parallelActivity.thisChatTokenShare,
      warningNote: parallelActivity.warningNote,
      activeConversations: parallelActivity.activeConversations
    },
    endQuotaRemaining: {
      remaining5hPercent: b5hEnd ? b5hEnd.remainingPercent : null,
      remainingWeeklyPercent: bWeeklyEnd ? bWeeklyEnd.remainingPercent : null
    }
  };

  delete store.activeTrackings[targetId];
  store.history.push(completedEntry);
  recomputeCalibrationStats(store);
  saveLearningsStore(store);

  return {
    success: true,
    learningRecorded: true,
    learningsFilePath: LEARNINGS_FILE,
    result: completedEntry,
    updatedCalibrationStats: store.calibrationStats
  };
}

async function toolGetQuotaLearnings(args = {}) {
  const store = loadLearningsStore();
  let history = [...(store.history || [])].reverse();

  if (args.model_name) {
    const q = args.model_name.toLowerCase();
    history = history.filter(h => (h.modelName || "").toLowerCase().includes(q));
  }
  if (args.task_category) {
    history = history.filter(h => h.taskCategory === args.task_category);
  }

  const limit = args.limit || 15;
  return {
    success: true,
    learningsFilePath: LEARNINGS_FILE,
    calibrationStats: store.calibrationStats,
    activeTrackings: store.activeTrackings,
    recentEntries: history.slice(0, limit)
  };
}

async function toolGetQuotaHistory() {
  let samples = loadHistorySamples();
  if (samples.length === 0) {
    await sampleHistoryQuietly(true);
    samples = loadHistorySamples();
  }

  const now = Date.now();
  const events = [];
  for (let i = 1; i < samples.length; i++) {
    const p = samples[i - 1];
    const c = samples[i];
    events.push({
      ts: c.ts,
      dG5: calcResetSafeDelta(p.g5, c.g5, p.g5r, c.g5r),
      dGW: calcResetSafeDelta(p.gw, c.gw, p.gwr, c.gwr),
      dC5: calcResetSafeDelta(p.c5, c.c5, p.c5r, c.c5r),
      dCW: calcResetSafeDelta(p.cw, c.cw, p.cwr, c.cwr)
    });
  }

  const buildSlots = (slotMinutes, count) => {
    const slotMs = slotMinutes * 60 * 1000;
    const endSlot = Math.floor(now / slotMs) * slotMs;
    const startSlot = endSlot - (count - 1) * slotMs;
    const arr = [];
    for (let i = 0; i < count; i++) {
      const ms = startSlot + i * slotMs;
      arr.push({ label: hhmm(ms), ms, geminiUsed: 0, claudeUsed: 0, geminiRem5h: null, claudeRem5h: null });
    }
    for (const ev of events) {
      if (ev.ts < startSlot || ev.ts >= endSlot + slotMs) continue;
      const idx = Math.floor((ev.ts - startSlot) / slotMs);
      if (idx >= 0 && idx < count) {
        arr[idx].geminiUsed = Number((arr[idx].geminiUsed + ev.dG5).toFixed(2));
        arr[idx].claudeUsed = Number((arr[idx].claudeUsed + ev.dC5).toFixed(2));
      }
    }
    for (const s of samples) {
      if (s.ts < startSlot || s.ts >= endSlot + slotMs) continue;
      const idx = Math.floor((s.ts - startSlot) / slotMs);
      if (idx >= 0 && idx < count) {
        arr[idx].geminiRem5h = s.g5;
        arr[idx].claudeRem5h = s.c5;
      }
    }
    return arr;
  };

  const slots10m = buildSlots(10, 36);
  const slots15m = buildSlots(15, 48);

  const dayTotals = new Map();
  for (const ev of events) {
    const k = localDateKey(ev.ts);
    const cur = dayTotals.get(k) || { g: 0, c: 0 };
    cur.g += ev.dGW;
    cur.c += ev.dCW;
    dayTotals.set(k, cur);
  }

  const todayD = new Date(now);
  todayD.setHours(0, 0, 0, 0);
  const dow = (todayD.getDay() + 6) % 7; // 0 = Mo .. 6 = So
  const mondayMs = todayD.getTime() - dow * 86400000;
  const dayNames = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
  const weekCompare = [];
  let curWeekG = 0, prevWeekG = 0, curWeekC = 0, prevWeekC = 0;

  for (let i = 0; i < 7; i++) {
    const cKey = localDateKey(mondayMs + i * 86400000);
    const pKey = localDateKey(mondayMs + (i - 7) * 86400000);
    const cVal = dayTotals.get(cKey) || { g: 0, c: 0 };
    const pVal = dayTotals.get(pKey) || { g: 0, c: 0 };
    const cg = Number(cVal.g.toFixed(2));
    const pg = Number(pVal.g.toFixed(2));
    const cc = Number(cVal.c.toFixed(2));
    const pc = Number(pVal.c.toFixed(2));
    curWeekG += cg; prevWeekG += pg; curWeekC += cc; prevWeekC += pc;
    weekCompare.push({ day: dayNames[i], currentGemini: cg, prevGemini: pg, currentClaude: cc, prevClaude: pc });
  }

  const month30d = [];
  let sumMG = 0, sumMC = 0, peakG = 0, peakDateG = null, peakC = 0, peakDateC = null;
  for (let i = 29; i >= 0; i--) {
    const dayMs = todayD.getTime() - i * 86400000;
    const k = localDateKey(dayMs);
    const v = dayTotals.get(k) || { g: 0, c: 0 };
    const gu = Number(v.g.toFixed(2));
    const cu = Number(v.c.toFixed(2));
    const dObj = new Date(dayMs);
    const lbl = String(dObj.getDate()).padStart(2, '0') + '.' + String(dObj.getMonth() + 1).padStart(2, '0') + '.';
    month30d.push({ date: k, label: lbl, geminiUsed: gu, claudeUsed: cu });
    sumMG += gu; sumMC += cu;
    if (gu >= peakG && gu > 0) { peakG = gu; peakDateG = lbl; }
    if (cu >= peakC && cu > 0) { peakC = cu; peakDateC = lbl; }
  }

  const twoHoursAgo = now - 2 * 3600000;
  const oneDayAgo = now - 86400000;
  const ev2h = events.filter(e => e.ts >= twoHoursAgo);
  const ev24h = events.filter(e => e.ts >= oneDayAgo);
  const span2h = samples.filter(s => s.ts >= twoHoursAgo);
  const hoursSpan2h = span2h.length >= 2 ? Math.max(0.17, (span2h[span2h.length - 1].ts - span2h[0].ts) / 3600000) : 1;
  const g5hUsed2h = ev2h.reduce((s, e) => s + e.dG5, 0);
  const c5hUsed2h = ev2h.reduce((s, e) => s + e.dC5, 0);
  const g5Rate = Number((g5hUsed2h / hoursSpan2h).toFixed(2));
  const c5Rate = Number((c5hUsed2h / hoursSpan2h).toFixed(2));
  const latest = samples[samples.length - 1] || null;
  const gWeek24h = Number(ev24h.reduce((s, e) => s + e.dGW, 0).toFixed(2));
  const cWeek24h = Number(ev24h.reduce((s, e) => s + e.dCW, 0).toFixed(2));

  const store = loadLearningsStore();
  const recentTasks = [...(store.history || [])].slice(-8).reverse().map(t => ({
    taskDescription: t.taskDescription || '',
    taskCategory: t.taskCategory || '',
    modelName: t.modelName || '',
    raw5hUsedPercent: t.raw5hUsedPercent ?? null,
    isolated5hUsedPercent: t.isolated5hUsedPercent ?? null,
    rawWeeklyUsedPercent: t.rawWeeklyUsedPercent ?? null,
    isolatedWeeklyUsedPercent: t.isolatedWeeklyUsedPercent ?? null,
    finishedAt: t.finishedAt || null
  }));

  return {
    success: true,
    historyFile: HISTORY_FILE,
    samplerIntervalMinutes: 10,
    trackingSince: samples[0]?.t || null,
    lastSampleAt: latest?.t || null,
    sampleCount: samples.length,
    burnRate: {
      gemini5hPerHour: g5Rate,
      claude5hPerHour: c5Rate,
      geminiWeeklyPerDay: gWeek24h,
      claudeWeeklyPerDay: cWeek24h,
      gemini5hEtaHours: (g5Rate > 0.1 && latest?.g5 != null) ? Number((latest.g5 / g5Rate).toFixed(1)) : null,
      claude5hEtaHours: (c5Rate > 0.1 && latest?.c5 != null) ? Number((latest.c5 / c5Rate).toFixed(1)) : null
    },
    slots10m,
    slots15m,
    weekCompare,
    weekTotals: {
      currentWeekGeminiTotal: Number(curWeekG.toFixed(2)),
      prevWeekGeminiTotal: Number(prevWeekG.toFixed(2)),
      currentWeekClaudeTotal: Number(curWeekC.toFixed(2)),
      prevWeekClaudeTotal: Number(prevWeekC.toFixed(2))
    },
    month30d,
    monthTotals: {
      avgDailyGemini: Number((sumMG / 30).toFixed(2)),
      peakDayGemini: peakG,
      peakDateGemini: peakDateG,
      avgDailyClaude: Number((sumMC / 30).toFixed(2)),
      peakDayClaude: peakC,
      peakDateClaude: peakDateC
    },
    recentTasks
  };
}

// Dispatch MCP tool calls
async function handleToolCall(name, args) {
  if (name === "get_antigravity_quota_summary") {
    return await toolGetQuotaSummary(args);
  }
  if (name === "get_antigravity_model_quotas") {
    return await toolGetModelQuotas();
  }
  if (name === "get_antigravity_user_status") {
    return await toolGetUserStatus();
  }
  if (name === "get_quota_history") {
    return await toolGetQuotaHistory();
  }
  if (name === "start_quota_tracking") {
    return await toolStartQuotaTracking(args);
  }
  if (name === "finish_quota_tracking") {
    return await toolFinishQuotaTracking(args);
  }
  if (name === "get_quota_learnings") {
    return await toolGetQuotaLearnings(args);
  }
  throw new Error(`Unknown tool: ${name}`);
}

// Handle incoming JSON-RPC 2.0 messages
async function handleMessage(msg) {
  const { id, method, params } = msg;

  if (method === "initialize") {
    const clientProto = params && params.protocolVersion;
    const negotiatedProto = (clientProto === "2025-03-26" || clientProto === "2024-11-05")
      ? clientProto
      : "2025-03-26";
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: negotiatedProto,
        capabilities: {
          tools: {},
          resources: {}
        },
        serverInfo: SERVER_INFO,
        instructions: MCP_INSTRUCTIONS
      }
    };
  }

  if (method && method.startsWith("notifications/")) {
    return null;
  }

  if (method === "ping") {
    return { jsonrpc: "2.0", id, result: {} };
  }

  if (method === "resources/list") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        resources: [
          {
            uri: QUOTA_APP_URI,
            name: "Quota Monitor",
            description: "Interactive Antigravity 2.0 5h & 7d Quota Monitor Dashboard",
            mimeType: "text/html;profile=mcp-app"
          }
        ]
      }
    };
  }

  if (method === "resources/read") {
    const uri = params && params.uri;
    if (uri === QUOTA_APP_URI) {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          contents: [
            {
              uri: QUOTA_APP_URI,
              mimeType: "text/html;profile=mcp-app",
              text: QUOTA_DASHBOARD_HTML,
              _meta: { ui: { prefersBorder: false } }
            }
          ]
        }
      };
    }
    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32602, message: `Resource not found: ${uri}` }
    };
  }

  if (method === "tools/list") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        tools: TOOLS
      }
    };
  }

  if (method === "tools/call") {
    const { name, arguments: args } = params || {};
    try {
      const data = await handleToolCall(name, args || {});
      const result = {
        content: [
          {
            type: "text",
            text: JSON.stringify(data, null, 2)
          }
        ]
      };
      if (data && typeof data === "object") {
        result.structuredContent = data;
      }
      return {
        jsonrpc: "2.0",
        id,
        result
      };
    } catch (err) {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          content: [
            {
              type: "text",
              text: JSON.stringify({ error: err.message }, null, 2)
            }
          ],
          isError: true
        }
      };
    }
  }

  return {
    jsonrpc: "2.0",
    id,
    error: {
      code: -32601,
      message: `Method '${method}' not found.`
    }
  };
}

// Streamable HTTP MCP 2025-03-26 Server (for official Antigravity v2.34+ Sidecars)
function startHttpMcpServer(port) {
  const server = http.createServer(async (req, res) => {
    const origin = String(req.headers.origin || '').trim();
    if (origin && !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin)) {
      res.writeHead(403);
      res.end();
      return;
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(204, { Allow: 'POST, DELETE, OPTIONS' });
      res.end();
      return;
    }

    const reqPath = (req.url || '/').split('?')[0];

    if (req.method === 'GET') {
      if (reqPath === '/health') {
        const payload = JSON.stringify({
          status: 'ok',
          name: SERVER_INFO.name,
          version: SERVER_INFO.version,
          lsEnvConfigured: Boolean(process.env.ANTIGRAVITY_LS_ADDRESS && process.env.ANTIGRAVITY_CSRF_TOKEN)
        });
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(payload) });
        res.end(payload);
        return;
      }
      res.writeHead(405, { Allow: 'POST, DELETE, OPTIONS' });
      res.end();
      return;
    }

    if (req.method === 'DELETE') {
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.method !== 'POST' || (reqPath !== '/' && !reqPath.startsWith('/mcp'))) {
      res.writeHead(404);
      res.end();
      return;
    }

    let rawBody = '';
    req.on('data', chunk => {
      rawBody += chunk;
      if (rawBody.length > 2 * 1024 * 1024) req.destroy();
    });
    req.on('end', async () => {
      const sessionHdr = req.headers['mcp-session-id'];
      const extraHeaders = sessionHdr ? { 'Mcp-Session-Id': sessionHdr } : {};
      let parsed;
      try {
        parsed = JSON.parse(rawBody || '{}');
      } catch (err) {
        const errPayload = JSON.stringify({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: `Parse error: ${err.message}` }
        });
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders });
        res.end(errPayload);
        return;
      }

      if (Array.isArray(parsed)) {
        const responses = [];
        for (const item of parsed) {
          if (item && typeof item === 'object') {
            const r = await handleMessage(item);
            if (r !== null && Object.prototype.hasOwnProperty.call(item, 'id')) {
              responses.push(r);
            }
          }
        }
        if (responses.length === 0) {
          res.writeHead(202, extraHeaders);
          res.end();
          return;
        }
        const out = JSON.stringify(responses);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(out), ...extraHeaders });
        res.end(out);
        return;
      }

      if (!parsed || typeof parsed !== 'object') {
        res.writeHead(400, extraHeaders);
        res.end();
        return;
      }

      if (!Object.prototype.hasOwnProperty.call(parsed, 'id')) {
        await handleMessage(parsed);
        res.writeHead(202, extraHeaders);
        res.end();
        return;
      }

      const response = await handleMessage(parsed);
      if (response === null) {
        res.writeHead(202, extraHeaders);
        res.end();
        return;
      }

      const out = JSON.stringify(response);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(out), ...extraHeaders });
      res.end(out);
    });
  });

  server.on('error', err => {
    if (err && err.code === 'EADDRINUSE') {
      process.exit(0);
    }
    process.exit(1);
  });

  server.listen(port, '127.0.0.1', () => {
    setTimeout(() => sampleHistoryQuietly(true), 5000).unref();
    setInterval(() => sampleHistoryQuietly(true), 10 * 60 * 1000).unref();
  });
}

function forwardToLocalSidecar(reqObj, port = 3842) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(reqObj);
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: '/mcp',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload)
        },
        timeout: 8000
      },
      res => {
        let body = '';
        res.on('data', d => (body += d));
        res.on('end', () => {
          if (res.statusCode === 202) return resolve(null);
          if (res.statusCode === 200) {
            try {
              return resolve(JSON.parse(body));
            } catch (e) {
              return reject(e);
            }
          }
          reject(new Error(`Sidecar HTTP ${res.statusCode}`));
        });
      }
    );
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Sidecar timeout'));
    });
    req.write(payload);
    req.end();
  });
}

// Main stdio / HTTP entrypoint
function main() {
  let httpPort = Number(process.env.ANTIGRAVITY_QUOTA_HTTP_PORT || 0);
  const idx = process.argv.indexOf('--http-port');
  if (idx !== -1 && process.argv[idx + 1]) {
    httpPort = Number(process.argv[idx + 1]) || 0;
  }

  if (httpPort > 0) {
    startHttpMcpServer(httpPort);
    return;
  }

  const hasDirectLsEnv = Boolean(process.env.ANTIGRAVITY_LS_ADDRESS);
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: false
  });

  rl.on('line', async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const parsed = JSON.parse(trimmed);
      let response;
      if (!hasDirectLsEnv && parsed && parsed.method === 'tools/call') {
        try {
          response = await forwardToLocalSidecar(parsed, 3842);
        } catch {
          response = await handleMessage(parsed);
        }
      } else {
        response = await handleMessage(parsed);
      }
      if (response !== null) {
        process.stdout.write(JSON.stringify(response) + "\n");
      }
    } catch (err) {
      const errorResponse = {
        jsonrpc: "2.0",
        id: null,
        error: {
          code: -32700,
          message: `Parse error: ${err.message}`
        }
      };
      process.stdout.write(JSON.stringify(errorResponse) + "\n");
    }
  });
}

main();
