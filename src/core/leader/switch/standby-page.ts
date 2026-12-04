/**
 * The one page the standby of a handed-over home serves (handed-over.ts): what happened, and where Walnut runs now.
 * With the experiment switchable_leader on and a switch that stopped after this home's server stopped for it, the page
 * leads with that switch's view (standby-switch.ts): its state, its steps, and the keys its facts allow, shown to the
 * person at this machine only (anyone else reads the same view with no key). It says "which leads now" only of a
 * switch that was handed over. Off, the page is as it always was.
 */
import type { HandedOverStandby } from './handed-over.js'
import type { RecoveryKey, StandbyRecovery } from './standby-switch.js'

const escapeHtml = (t: string) => t.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

/**
 * The page's own check, every 2 s: once this port no longer answers as the standby (this
 * machine's replica serves the console here now), it loads again. A poll that fails (the second
 * between the standby letting the port go and the replica taking it) is only tried again, where a
 * meta refresh that failed would never fire again.
 */
const STANDBY_PAGE_POLL = `setInterval(function(){fetch('/api/health',{cache:'no-store'}).then(function(r){if(r.status>=500)return;return r.json().catch(function(){return null}).then(function(j){if(!j||j.standby!==true)location.reload()})}).catch(function(){})},2000)`

/**
 * The switch's view as it was drawn (`key`): the page loads again once the standby reads it otherwise. Two looks in a
 * row that get no answer show the window's words for it (SwitchPanel's No update): what the page says is what it last
 * heard.
 */
const recoveryPoll = (key: string) => `var fails=0;function heard(ok){fails=ok?0:fails+1;var o=document.getElementById('rec-offline');if(o)o.hidden=fails<2}
setInterval(function(){fetch('/api/leader/status',{cache:'no-store'}).then(function(r){if(!r.ok){heard(false);return}return r.json().then(function(j){heard(true);var k=j&&j.recovery?j.recovery.key:'';if(j&&j.standby===true&&k!==${JSON.stringify(key)})location.reload()})}).catch(function(){heard(false)})},2000)`

/** How long Walnut has been down, in the window's words (switch-model.ts downWords): seconds, then minutes, then hours. */
export function downWords(s: number): string {
  const n = Math.max(0, s)
  return n < 60 ? `${Math.round(n)} s` : n < 3600 ? `${Math.round(n / 60)} min` : `${Math.round(n / 3600)} h`
}
/** downWords in the page's script, over `s`: the line ticks each second. */
const DOWN_WORDS_JS = `s<60?Math.round(s)+' s':s<3600?Math.round(s/60)+' min':Math.round(s/3600)+' h'`

/**
 * Times in the person's own clock; the downtime ticks each second; a key posts its route and says it was taken (the poll loads the page again as the
 * view moves on), or says why it was refused and gives the keys back.
 */
const RECOVERY_SCRIPT = `function down(){document.querySelectorAll('[data-down-since]').forEach(function(e){var s=Math.max(0,(Date.now()-+e.getAttribute('data-down-since'))/1000);e.textContent=${DOWN_WORDS_JS}})}down();setInterval(down,1000);
document.querySelectorAll('time[data-ms]').forEach(function(t){t.textContent=new Date(+t.getAttribute('data-ms')).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'})});
var keys=document.querySelectorAll('button[data-act]'),err=document.getElementById('rec-error');
keys.forEach(function(b){var label=b.textContent;b.addEventListener('click',function(){keys.forEach(function(x){x.disabled=true});b.textContent=b.getAttribute('data-busy');b.setAttribute('aria-busy','true');err.hidden=true;
fetch('/api/leader-hosts/switch/'+b.getAttribute('data-act'),{method:'POST',headers:{'content-type':'application/json'},body:'{}'}).then(function(r){return r.json().catch(function(){return {}}).then(function(j){if(!r.ok)throw new Error(j.error||('status '+r.status))})}).then(function(){var ok=document.getElementById('rec-asked');ok.hidden=false}).catch(function(e){err.textContent=e.message;err.hidden=false;b.textContent=label;b.removeAttribute('aria-busy');keys.forEach(function(x){x.disabled=false})})})});`

const KEY_WORDS: Record<RecoveryKey, { label: string; busy: string; act: 'resume' | 'cancel'; main: boolean }> = {
  resume: { label: 'Recheck and resume', busy: 'Checking...', act: 'resume', main: true },
  finish: { label: 'Finish the switch', busy: 'Finishing...', act: 'resume', main: true },
  cancel: { label: 'Request cancellation', busy: 'Requesting...', act: 'cancel', main: false },
}

/** The window's words for a step's state (SwitchPanel.tsx STEP_WORD); the steps in their order, as there. */
const STEP_WORD: Record<StandbyRecovery['steps'][number]['state'], string> = { now: 'Now', done: 'Done', next: 'Not yet' }

const STYLE = 'body{font:15px/1.5 -apple-system,system-ui,sans-serif;max-width:36rem;margin:15vh auto;padding:0 1.5rem;color:#222}h1{font-size:1.3rem}code{font-size:.9em}'
const RECOVERY_STYLE = '.rec{border:1px solid #ddd;border-radius:16px;padding:1rem 1.25rem;margin:1.5rem 0}.rec h2{font-size:1.05rem;margin:.25rem 0 .5rem}.rec .word{font-size:.85rem;color:#8a5a00;margin:0}.rec[data-phase=running] .word,.rec[data-phase=asked] .word{color:#1f5fbf}.rec .steps{list-style:none;padding:0;margin:.75rem 0;border-top:1px solid #eee}.rec .steps li{display:flex;justify-content:space-between;gap:1rem;padding:.4rem 0;border-bottom:1px solid #eee}.rec .steps .st{font-size:.85rem;white-space:nowrap}.rec .steps .st::before{content:"";display:inline-block;width:.45rem;height:.45rem;border-radius:50%;background:currentColor;margin-right:.4rem;vertical-align:.1em}.rec li[data-state=now]{font-weight:600}.rec li[data-state=now] .st{color:#1f5fbf}.rec li[data-state=done] .st{color:#2e7d32}.rec li[data-state=next]{color:#666}.rec .keys{display:flex;gap:.5rem;flex-wrap:wrap;margin:.75rem 0}.rec button{font:inherit;border-radius:999px;padding:.4rem .9rem;border:1px solid #bbb;background:#fff;cursor:pointer}.rec button.main{background:#1f5fbf;border-color:#1f5fbf;color:#fff}.rec button:disabled{opacity:.6;cursor:default}.rec button[aria-busy=true]{opacity:1}.rec .quiet{color:#666;font-size:.9rem}.rec [role=alert]{color:#a40000}'

function recoveryBlock(r: StandbyRecovery, person: boolean, now: number): string {
  const steps = r.steps.length
    ? `<ul class="steps" aria-label="Steps of the switch">${r.steps.map((s) => `<li data-state="${s.state}"><span>${escapeHtml(s.title)}</span><span class="st">${STEP_WORD[s.state]}</span></li>`).join('')}</ul>`
    : ''
  // A caller who gets no key reads the help without the keys it names, and which of them the person here has.
  const elsewhere = !person && r.keys.length > 0
  const help = elsewhere ? (r.helpElsewhere === undefined ? r.help : r.helpElsewhere) : r.help
  const keys = person && r.keys.length
    ? `<div class="keys">${r.keys.map((k) => `<button type="button" data-act="${KEY_WORDS[k].act}" data-busy="${KEY_WORDS[k].busy}"${KEY_WORDS[k].main ? ' class="main"' : ''}>${KEY_WORDS[k].label}</button>`).join('')}</div>`
    : elsewhere ? `<p class="quiet">Only you, at this computer, can ${r.keys.join(' or ')} it: open this page there.</p>` : ''
  return `<section class="rec" data-phase="${r.phase}" aria-labelledby="rec-title">
<p class="word">${escapeHtml(r.word)}</p>
<h2 id="rec-title">${escapeHtml(r.title)}</h2>
${r.downSince === null ? '' : r.downCommitted
    ? `<p id="rec-down">Walnut on this computer stopped <span data-down-since="${r.downSince}">${downWords((now - r.downSince) / 1000)}</span> ago.</p>`
    : `<p id="rec-down">Walnut has been down <span data-down-since="${r.downSince}">${downWords((now - r.downSince) / 1000)}</span>.</p>`}
${r.text ? `<p>${escapeHtml(r.text)}</p>` : ''}
${help ? `<p>${escapeHtml(help)}</p>` : ''}
${r.ended ? `<p>${escapeHtml(r.ended)}</p>` : ''}
${steps}
${keys}
${r.command ? `<p>${r.phase === 'running' || r.phase === 'asked' ? 'To see where it stands from a terminal on this computer, run' : 'On this computer, run'} <code>${escapeHtml(r.command)}</code>.</p>` : ''}
${r.readAt ? `<p class="quiet">Read from the witnesses at <time data-ms="${r.readAt}"></time>; this page loads again when it changes.</p>` : ''}
<p role="status" id="rec-asked" hidden>Asked: the command runs on this computer.</p>
<p role="status" class="quiet" id="rec-offline" hidden>Reconnecting: this page shows what it last heard.</p>
<p role="alert" id="rec-error" hidden></p>
</section>`
}

/**
 * The standby page. `switching`: the experiment is on (`on`), with the stopped switch's view when there is one to
 * show, and whether the caller is the person at this machine (only then are the keys drawn).
 */
export function standbyPage(s: HandedOverStandby, switching?: { on: boolean; recovery: StandbyRecovery | null; person: boolean }, now = Date.now()): string {
  const on = !!switching?.on
  const r = on ? switching!.recovery : null
  // Before the hand-off no machine "leads now" for sure: with the experiment on, said only of a home handed over.
  const midSwitch = on && s.marker?.state === 'switching' && !s.marker.torn
  const lead = midSwitch ? '' : `<p>${s.leader ? `Open Walnut on <code>${escapeHtml(s.leader)}</code>, which leads now.` : 'Open Walnut on the machine that leads now.'} Nothing here changes while this machine waits: its data stays as it was handed over.</p>
${s.leaderDoors.length ? `<p>It is reached at ${s.leaderDoors.map((d) => `<code>${escapeHtml(d)}</code>`).join(', ')}.</p>` : ''}
<p>To make this machine lead again, run <code>walnut leader switch --back</code> on the machine that leads.</p>
`
  const message = r ? '' : `<p>${escapeHtml(s.message.charAt(0).toUpperCase() + s.message.slice(1))}.</p>\n`
  const kept = midSwitch ? '<p>Nothing here changes while this computer waits: its data stays as it was when Walnut stopped for the switch.</p>\n' : ''
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Walnut: standby</title>
<noscript><meta http-equiv="refresh" content="15"></noscript>
<style>${STYLE}${on ? RECOVERY_STYLE : ''}</style>
</head><body>
<h1>This Walnut is on standby</h1>
${r ? `${recoveryBlock(r, switching!.person, now)}\n` : ''}${message}${kept}${lead}<script>${STANDBY_PAGE_POLL}</script>
${on ? `<script>${recoveryPoll(r?.key ?? '')}</script>\n` : ''}${r ? `<script>${RECOVERY_SCRIPT}</script>\n` : ''}</body></html>
`
}
