// PR Open Comments: on GitHub pull requests, hide everything except unresolved review threads.
//
// The script never removes anything. It sets data-proc="hide" / "keep" on page elements, and
// content.css hides the "hide" ones only while <html> has the proc-active class.
// Attributes are used instead of classes because React rewrites className on re-render.
(() => {
  'use strict';

  // All GitHub markup the extension depends on lives here. Checked against github.com in Dec 2026.
  const SEL = {
    // Conversation tab (server-rendered, classic markup)
    timelineItem: '.js-timeline-item',
    thread: '.js-resolvable-timeline-thread-container',
    openThread: '.js-resolvable-timeline-thread-container[data-resolved="false"]',
    resolvedThread: '.js-resolvable-timeline-thread-container[data-resolved="true"]',
    timelineSubItem: '.TimelineItem',
    timelineBadge: ':scope > .TimelineItem-badge',
    discussionBlock: '.js-discussion > *',
    commentGroup: '.timeline-comment-group',
    keepInDiscussion: '#new_comment_field, .js-new-comment-form, .ajax-pagination-form',

    // Files changed tab, React view (/pull/N/changes). Class names carry a hash suffix, hence [class*=].
    reactFileEntry: '[class*="diffEntry__"]',
    reactFileAnchor: '[id^="diff-"]',
    reactFileName: '[class*="file-name__"]',
    reactRow: 'tbody > tr',
    reactMarker: '[data-marker-id]',
    reactThreadBody: '[class*="ReviewThreadContainer"]',
    reactResolvedLabel: '[class*="ResolvableContainer"] [data-component="Label"]',
    reactTreeItem: 'li[role="treeitem"]',
    reactTreeGroup: 'ul[role="group"]',
    embeddedData: 'script[data-target="react-app.embeddedData"]',

    // Files changed tab, classic view (older /files page)
    classicFile: '.file.js-file, .file[data-tagsearch-path]',
    classicRow: 'table.diff-table > tbody > tr',
  };

  const CONTEXT_LINES = 3; // diff lines kept above and below each open thread
  const STORAGE_KEY = 'procEnabled';

  let enabled = false;
  let currentKey = null; // pathname of the PR page being handled
  let data = null; // thread data for the Files tab, from GitHub's embedded JSON
  const domThreadOpen = new Map(); // thread id -> open?, as last seen rendered (newer than `data`)
  const domFileThreads = new Map(); // file digest -> Set(thread id), as seen rendered
  const autoLoaded = new Set(); // file digests whose "Load Diff" button we already pressed

  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const setProc = (el, v) => {
    if (el.dataset.proc !== v) el.dataset.proc = v;
  };
  const clearProc = (el) => {
    if (el.dataset.proc !== undefined) delete el.dataset.proc;
  };
  const addTo = (map, key, value) => {
    if (!map.has(key)) map.set(key, new Set());
    map.get(key).add(value);
  };

  // ---------------------------------------------------------------- page detection

  function pageInfo() {
    const m = location.pathname.match(/^\/[^/]+\/[^/]+\/pull\/(\d+)(?:\/(files|changes)(?:\/.*)?)?\/?$/);
    if (!m) return null;
    return { pr: m[1], view: m[2] ? 'files' : 'conversation', key: location.pathname };
  }

  // ---------------------------------------------------------------- Conversation tab

  function markConversation() {
    let open = 0;
    for (const item of $$(SEL.timelineItem)) {
      const openThreads = item.querySelectorAll(SEL.openThread).length;
      if (!openThreads) {
        setProc(item, 'hide');
        continue;
      }
      open += openThreads;
      setProc(item, 'keep');
      // Inside a review that has open threads: keep the review header (the row with the badge)
      // and the open threads; hide the review summary text and the resolved threads.
      for (const sub of $$(SEL.timelineSubItem, item)) {
        if (sub.closest(SEL.thread)) continue;
        const keep = sub.querySelector(SEL.openThread) || sub.querySelector(SEL.timelineBadge);
        setProc(sub, keep ? 'keep' : 'hide');
      }
      for (const t of $$(SEL.resolvedThread, item)) setProc(t, 'hide');
    }
    // The PR description sits beside the timeline, not in it. Hide wrappers that hold a comment
    // but no timeline items, form or "load more" control.
    for (const block of $$(SEL.discussionBlock)) {
      const isComment = block.querySelector(SEL.commentGroup);
      const mustStay = block.querySelector(SEL.timelineItem) || block.querySelector(SEL.keepInDiscussion);
      if (isComment && !mustStay) setProc(block, 'hide');
    }
    return { count: open, known: true };
  }

  // ---------------------------------------------------------------- Files tab, React view

  function parseRoute(text, pr) {
    try {
      const route = JSON.parse(text).payload.pullRequestsChangesRoute;
      if (route && String(route.pullRequest?.number) === pr) return route;
    } catch (_) {
      /* not the changes route */
    }
    return null;
  }

  function buildData(route) {
    const threadOpen = new Map();
    for (const [id, t] of Object.entries(route.markers?.threads || {})) threadOpen.set(String(id), !t.isResolved);
    const fileThreads = new Map();
    const digestToPath = new Map();
    for (const s of route.diffSummaries || []) {
      digestToPath.set(s.pathDigest, s.path);
      for (const marker of Object.values(s.markersMap || {})) {
        for (const t of marker?.threads || []) addTo(fileThreads, s.pathDigest, String(t.id));
      }
    }
    const complete =
      !route.markers?.threadsPageInfo?.hasNextPage && !route.pageLimits?.reviewThreadsLimitExceeded;
    return { threadOpen, fileThreads, digestToPath, complete };
  }

  // The Files list is virtualized: files off screen are empty placeholders. To know which of them
  // have open threads, read the thread map GitHub embeds in the page. After a client-side
  // navigation the embedded copy belongs to another page, so fetch this page's HTML instead.
  async function loadChangesData(page) {
    const key = page.key;
    let route = parseRoute(document.querySelector(SEL.embeddedData)?.textContent, page.pr);
    if (!route) {
      try {
        const res = await fetch(location.pathname, { credentials: 'same-origin' });
        const doc = new DOMParser().parseFromString(await res.text(), 'text/html');
        route = parseRoute(doc.querySelector(SEL.embeddedData)?.textContent, page.pr);
      } catch (_) {
        /* fall back to what is rendered */
      }
    }
    if (currentKey !== key || !route) return;
    data = buildData(route);
    schedule();
  }

  function isOpen(id) {
    if (domThreadOpen.has(id)) return domThreadOpen.get(id);
    if (data?.threadOpen.has(id)) return data.threadOpen.get(id);
    return !(data && data.complete); // unknown thread: keep it visible unless the data is complete
  }

  const entryDigest = (entry) => entry.querySelector(SEL.reactFileAnchor)?.id.slice(5) || null;

  function readMarker(m) {
    if (!m.querySelector(SEL.reactThreadBody)) return null; // not a review thread
    const resolved = $$(SEL.reactResolvedLabel, m).some((l) => /resolved/i.test(l.textContent));
    return { id: String(m.dataset.markerId), open: !resolved };
  }

  function trimRows(entry) {
    const rows = $$(SEL.reactRow, entry);
    const anchors = [];
    rows.forEach((row, i) => {
      for (const m of row.querySelectorAll(SEL.reactMarker)) {
        const t = readMarker(m);
        if (!t) continue;
        if (isOpen(t.id)) {
          anchors.push(i);
          setProc(m, 'keep');
        } else {
          setProc(m, 'hide');
        }
      }
    });
    if (!anchors.length) {
      rows.forEach(clearProc); // thread not rendered yet: show the whole file for now
      return;
    }
    const keep = new Set();
    for (const a of anchors) {
      for (let i = a - CONTEXT_LINES; i <= a + CONTEXT_LINES; i++) keep.add(i);
    }
    rows.forEach((row, i) => setProc(row, keep.has(i) ? 'keep' : 'hide'));
  }

  // Large files show a "Load Diff" button instead of the code. A file kept for an open thread is
  // only useful with its code, so press the button for it (once per file).
  function autoLoadDiff(entry, digest) {
    if (!digest || autoLoaded.has(digest)) return;
    const button = $$('button', entry).find((b) => /^\s*load diff\s*$/i.test(b.textContent));
    if (!button) return;
    autoLoaded.add(digest);
    button.click();
  }

  function markReactFiles() {
    const entries = $$(SEL.reactFileEntry);

    // What is rendered right now is newer than the embedded data (e.g. a thread just resolved).
    for (const m of $$(SEL.reactMarker)) {
      const t = readMarker(m);
      if (!t) continue;
      domThreadOpen.set(t.id, t.open);
      const entry = m.closest(SEL.reactFileEntry);
      const digest = entry && entryDigest(entry);
      if (digest) addTo(domFileThreads, digest, t.id);
    }

    const files = new Map();
    data?.fileThreads.forEach((ids, d) => ids.forEach((id) => addTo(files, d, id)));
    domFileThreads.forEach((ids, d) => ids.forEach((id) => addTo(files, d, id)));

    const openIds = new Set();
    files.forEach((ids) => ids.forEach((id) => isOpen(id) && openIds.add(id)));

    const hiddenPaths = new Set();
    for (const entry of entries) {
      const digest = entryDigest(entry);
      const ids = (digest && files.get(digest)) || new Set();
      const rendered = !!entry.querySelector(SEL.reactRow);
      const knownByData = !!(data && data.complete && digest && data.digestToPath.has(digest));
      let decision = null; // null = can't tell yet, leave visible
      if ([...ids].some(isOpen)) decision = 'keep';
      else if (rendered || knownByData) decision = 'hide';

      if (decision) setProc(entry, decision);
      else clearProc(entry);

      if (decision === 'keep') {
        if (rendered) trimRows(entry);
        else if (enabled) autoLoadDiff(entry, digest);
      }
      if (decision === 'hide') {
        const path =
          data?.digestToPath.get(digest) ||
          entry.querySelector(SEL.reactFileName)?.textContent.replace(/[\u200e\u200f]/g, '').trim();
        if (path) hiddenPaths.add(path);
      }
    }

    markTree(hiddenPaths);
    return { count: openIds.size, known: !!data };
  }

  function markTree(hiddenPaths) {
    const items = $$(SEL.reactTreeItem);
    const isDir = (li) => !!li.querySelector(SEL.reactTreeGroup);
    for (const li of items) {
      if (!isDir(li)) setProc(li, hiddenPaths.has(li.id) ? 'hide' : 'keep');
    }
    for (const li of items.reverse()) {
      if (!isDir(li)) continue;
      const files = $$(SEL.reactTreeItem, li).filter((x) => !isDir(x));
      setProc(li, files.length && files.every((f) => f.dataset.proc === 'hide') ? 'hide' : 'keep');
    }
  }

  // ---------------------------------------------------------------- Files tab, classic view

  function markClassicFiles() {
    let open = 0;
    for (const file of $$(SEL.classicFile)) {
      const openThreads = $$(SEL.openThread, file);
      open += openThreads.length;
      if (!openThreads.length) {
        setProc(file, 'hide');
        continue;
      }
      setProc(file, 'keep');
      const rows = $$(SEL.classicRow, file);
      const keep = new Set();
      rows.forEach((row, i) => {
        if (row.querySelector(SEL.openThread)) {
          for (let j = i - CONTEXT_LINES; j <= i; j++) keep.add(j); // comment rows sit below their line
        }
      });
      rows.forEach((row, i) => setProc(row, keep.has(i) ? 'keep' : 'hide'));
    }
    return { count: open, known: true };
  }

  // ---------------------------------------------------------------- UI

  function ensureUI() {
    let btn = document.getElementById('proc-toggle');
    if (!btn) {
      btn = document.createElement('button');
      btn.id = 'proc-toggle';
      btn.type = 'button';
      btn.title = 'Show only unresolved review threads (Alt+Shift+O)';
      btn.innerHTML =
        '<span class="proc-dot"></span><span class="proc-label">Open comments only</span><span class="proc-count">…</span>';
      btn.addEventListener('click', toggle);
      document.body.appendChild(btn);
    }
    let note = document.getElementById('proc-empty');
    if (!note) {
      note = document.createElement('div');
      note.id = 'proc-empty';
      note.textContent = 'No open comments 🎉';
      document.body.appendChild(note);
    }
    return { btn, note };
  }

  function updateUI({ count, known }) {
    const { btn, note } = ensureUI();
    const text = known ? String(count) : '…';
    const span = btn.querySelector('.proc-count');
    if (span.textContent !== text) span.textContent = text;
    btn.setAttribute('aria-pressed', String(enabled));
    const show = known && count === 0 ? '1' : '0';
    if (note.dataset.show !== show) note.dataset.show = show;
  }

  function removeUI() {
    document.getElementById('proc-toggle')?.remove();
    document.getElementById('proc-empty')?.remove();
  }

  function applyEnabled() {
    document.documentElement.classList.toggle('proc-active', enabled && !!pageInfo());
  }

  function toggle() {
    enabled = !enabled;
    applyEnabled();
    chrome.storage.local.set({ [STORAGE_KEY]: enabled });
    if (enabled) window.scrollTo({ top: 0 });
    schedule();
  }

  // ---------------------------------------------------------------- main loop

  function reset() {
    for (const el of $$('[data-proc]')) clearProc(el);
    data = null;
    loadingFor = null;
    domThreadOpen.clear();
    domFileThreads.clear();
    autoLoaded.clear();
  }

  function run() {
    const page = pageInfo();
    applyEnabled();
    if (!page) {
      if (currentKey) {
        currentKey = null;
        reset();
        removeUI();
      }
      return;
    }
    if (page.key !== currentKey) {
      currentKey = page.key;
      reset();
    }
    let result;
    if (page.view === 'conversation') {
      result = markConversation();
    } else if (document.querySelector(SEL.reactFileEntry)) {
      if (!data) loadChangesDataOnce(page);
      result = markReactFiles();
    } else {
      result = markClassicFiles();
    }
    updateUI(result);
  }

  // The React list can mount after the first pass; start the data load the first time it shows up.
  let loadingFor = null;
  function loadChangesDataOnce(page) {
    if (loadingFor === page.key) return;
    loadingFor = page.key;
    loadChangesData(page);
  }

  let timer = null;
  function schedule() {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      run();
    }, 150);
  }

  // GitHub navigates without page loads and renders diffs lazily, so re-run on DOM changes.
  // data-proc is not in the attribute filter, so our own writes do not retrigger the observer.
  new MutationObserver(schedule).observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['data-resolved'],
  });
  document.addEventListener('turbo:load', schedule);
  window.addEventListener('popstate', schedule);

  document.addEventListener('keydown', (e) => {
    if (!(e.altKey && e.shiftKey && e.code === 'KeyO') || !pageInfo()) return;
    const t = e.target;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    e.preventDefault();
    toggle();
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && STORAGE_KEY in changes) {
      enabled = !!changes[STORAGE_KEY].newValue;
      schedule();
    }
  });

  chrome.storage.local.get({ [STORAGE_KEY]: false }, (v) => {
    enabled = !!v[STORAGE_KEY];
    run();
  });
})();
