// The steps app-memory.mjs takes both shells through, in the console's own page: made-up data, no sound.
(() => {
  if (window.__appMemory || !/^http:\/\/localhost/.test(location.href)) return
  window.__appMemory = true
  HTMLMediaElement.prototype.play = () => Promise.resolve()
  window.AudioContext = window.webkitAudioContext = undefined
  const say = (what) => console.log(`[app-memory] ${what} at ${Date.now()} ${document.getElementsByTagName('*').length} nodes, ${document.querySelectorAll('.session-panel').length} chats, ${document.querySelectorAll('.session-msg').length} messages, window ${innerWidth}x${innerHeight}@${devicePixelRatio}`)
  const chats = ['pw-heavy-home-1-session', 'pw-heavy-home-2-session', 'pw-heavy-home-3-session', 'pw-heavy-pin-1-session']
  const put = (key, value) => localStorage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value))
  if (!localStorage.getItem('app-memory-ready')) {
    put('app-memory-ready', '1')
    put('walnut-todo-quick-views-visible', 'true'); put('walnut-todo-active-section', 'all'); put('walnut-todo-panel-design', 'project')
    put('walnut-todo-collapsed-sections', ['wait']); put('walnut-todo-status-sections', {})
    put('open-walnut-layout:org-columns', { v: 1, value: [] }); put('walnut.org.place', { node: 'main' })
    put('open-walnut-layout:home-columns', { v: 1, value: chats.map((id) => ({ id, locked: false })) })
    location.replace('/?' + new URLSearchParams(chats.map((id, i) => ['s' + (i + 1), id])))
    return
  }
  const links = {
    org: ['[data-testid="sidebar-org"]'],
    home: ['.sidebar-home-group a[href="/"]', 'a.sidebar-link[href="/"]', '[data-testid="sidebar-core-app-home"]'],
    tasks: ['[data-testid="sidebar-core-app-tasks"]', 'a.sidebar-link[href="/tasks"]'],
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  void (async () => {
    say('start')
    await sleep(60_000)
    say('rest')
    for (let round = 0; round < 6; round++) {
      for (const place of ['org', 'home', 'tasks', 'home']) {
        const link = links[place].map((s) => document.querySelector(s)).find(Boolean)
        if (link) link.click(); else say(`no-${place}`)
        await sleep(2000)
      }
    }
    await sleep(30_000)
    say('end')
  })()
})()
