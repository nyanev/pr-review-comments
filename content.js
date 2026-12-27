// PR Open Comments: on GitHub pull requests, hide everything except unresolved review threads,
// and optionally hide test files.
//
// The script never removes anything. It marks page elements with attributes, and content.css
// hides them only while <html> has the matching class:
//   data-proc="hide"       hidden while html.proc-active  (open comments only)
//   data-proc-test="hide"  hidden while html.proc-tests   (hide test files)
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
    threadPath: 'a.text-mono[href*="#diff-"]',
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

    // PR header line count ("+2,297 -8 ■■■■□"), on every PR tab
    diffstatSquare: '[data-testid$=" diffstat"]',
    pageHeader: '[class*="PageHeader"]',
    diffstatAdd: '.fgColor-success',
    diffstatDel: '.fgColor-danger',

    // Files changed tab, classic view (older /files page)
    classicFile: '.file.js-file, .file[data-tagsearch-path]',
    classicRow: 'table.diff-table > tbody > tr',
  };

  // A path is a test file if any of these match. Edit to suit your projects.
  const TEST_FILE_PATTERNS = [
    // test folders anywhere in the path
    /(^|\/)(tests?|__tests__|__mocks__|__snapshots__|__fixtures__|spec|specs|e2e|testdata|fixtures)\//i,
    // foo.test.ts, foo.spec.js, foo_test.go, foo_spec.rb, foo-test.js, foo.test.ts.snap
    /[._-](test|spec)s?\.[^/]+$/i,
    // test_foo.py
    /(^|\/)test_[^/]+\.py$/i,
    // FooTest.java, FooTests.cs, FooSpec.groovy, FooIT.kt, FooTest.php
    /(Test|Tests|Spec|IT)\.(java|kt|kts|scala|groovy|cs|swift|php)$/,
    // Jest snapshots
    /\.snap$/i,
  ];
  const isTestPath = (path) => !!path && TEST_FILE_PATTERNS.some((re) => re.test(path));

  const CONTEXT_LINES = 3; // diff lines kept above and below each open thread
  const KEY_ENABLED = 'procEnabled';
  const KEY_TESTS = 'procHideTests';

  let enabled = false; // open comments only
  let hideTests = false; // hide test files
  let currentKey = null; // pathname of the PR page being handled
  let data = null; // thread data for the Files tab, from GitHub's embedded JSON
  const domThreadOpen = new Map(); // thread id -> open?, as last seen rendered (newer than `data`)
  const domFileThreads = new Map(); // file digest -> Set(thread id), as seen rendered
  const domDigestPath = new Map(); // file digest -> path, as seen rendered
  const autoLoaded = new Set(); // file digests whose "Load Diff" button we already pressed
  let stats = null; // line counts for the whole PR, with and without test files
  let statsFor = null; // PR path the stats were loaded (or are loading) for

  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const setProc = (el, v) => {
    if (el.dataset.proc !== v) el.dataset.proc = v;
  };
  const clearProc = (el) => {
    if (el.dataset.proc !== undefined) delete el.dataset.proc;
  };
  const setTest = (el, isTest) => {
    if (isTest) {
      if (el.dataset.procTest !== 'hide') el.dataset.procTest = 'hide';
    } else if (el.dataset.procTest !== undefined) {
      delete el.dataset.procTest;
    }
  };
  const setFirst = (el, first) => {
    if (first) {
      if (el.dataset.procFirst !== '1') el.dataset.procFirst = '1';
    } else if (el.dataset.procFirst !== undefined) {
      delete el.dataset.procFirst;
    }
  };
  const addTo = (map, key, value) => {
    if (!map.has(key)) map.set(key, new Set());
    map.get(key).add(value);
  };

  // ---------------------------------------------------------------- page detection

  function pageInfo() {
    const m = location.pathname.match(/^(\/[^/]+\/[^/]+\/pull\/(\d+))(?:\/(files|changes)(?:\/.*)?)?\/?$/);
    if (!m) return null;
    return { pr: m[2], base: m[1], view: m[3] ? 'files' : 'conversation', key: location.pathname };
  }

  // ---------------------------------------------------------------- Conversation tab

  function markConversation() {
    const testThread = (t) => isTestPath(t.querySelector(SEL.threadPath)?.textContent.trim());
    // An open thread counts unless it is on a test file and test files are hidden.
    const counted = (root) => $$(SEL.openThread, root).filter((t) => !(hideTests && testThread(t)));

    for (const t of $$(SEL.thread)) setTest(t, testThread(t));

    let open = 0;
    for (const item of $$(SEL.timelineItem)) {
      const openThreads = counted(item).length;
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
        const keep = counted(sub).length || sub.querySelector(SEL.timelineBadge);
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
  // Use the copy embedded in this page when it is the page asked for, otherwise fetch it (as the
  // signed-in user, same origin). Resolves to null when the data can't be read.
  async function getRoute(path, pr) {
    if (location.pathname === path) {
      const route = parseRoute(document.querySelector(SEL.embeddedData)?.textContent, pr);
      if (route) return route;
    }
    try {
      const res = await fetch(path, { credentials: 'same-origin' });
      const doc = new DOMParser().parseFromString(await res.text(), 'text/html');
      return parseRoute(doc.querySelector(SEL.embeddedData)?.textContent, pr);
    } catch (_) {
      return null;
    }
  }

  async function loadChangesData(page) {
    const key = page.key;
    const route = await getRoute(location.pathname, page.pr);
    if (currentKey !== key || !route) return;
    data = buildData(route);
    schedule();
  }

  // ---------------------------------------------------------------- line counts without tests

  // The header's "+N -M" covers the whole PR, so total the per-file counts of the PR's own
  // changes page (not a single-commit view) and again without test files.
  async function loadStats(page) {
    if (statsFor === page.base) return;
    statsFor = page.base;
    stats = null;
    const route = await getRoute(page.base + '/changes', page.pr);
    if (statsFor !== page.base || !route) return;
    const s = { base: page.base, add: 0, del: 0, addNoTest: 0, delNoTest: 0, testFiles: 0 };
    for (const f of route.diffSummaries || []) {
      const add = f.linesAdded || 0;
      const del = f.linesDeleted || 0;
      s.add += add;
      s.del += del;
      if (isTestPath(f.path)) s.testFiles++;
      else {
        s.addNoTest += add;
        s.delNoTest += del;
      }
    }
    stats = s;
    schedule();
  }

  const fmt = (n) => n.toLocaleString('en-US');
  const headerNumber = (group, sel) => {
    const text = group.querySelector(sel)?.textContent.replace(/[^\d]/g, '');
    return text ? Number(text) : null;
  };

  function markStats(page) {
    const groups = new Set();
    for (const square of $$(SEL.diffstatSquare)) {
      const group = square.parentElement?.parentElement;
      if (group && group.closest(SEL.pageHeader) && !group.closest(SEL.reactFileEntry)) groups.add(group);
    }
    for (const group of groups) {
      let el = group.querySelector(':scope > .proc-stat');
      const s = stats && stats.base === page.base ? stats : null;
      // Show it only for a PR that touches tests, and only when our totals agree with GitHub's
      // (they won't if GitHub left files out of the page data, as it can on huge PRs).
      const agrees =
        s && headerNumber(group, SEL.diffstatAdd) === s.add && headerNumber(group, SEL.diffstatDel) === s.del;
      if (!s || !s.testFiles || !agrees) {
        el?.remove();
        continue;
      }
      const value = `${s.addNoTest}/${s.delNoTest}`;
      if (el && el.dataset.value === value) continue;
      if (!el) {
        el = document.createElement('span');
        el.className = 'proc-stat';
        group.appendChild(el);
      }
      el.dataset.value = value;
      el.title = `Lines changed without the ${s.testFiles} test file${s.testFiles === 1 ? '' : 's'}`;
      el.innerHTML =
        '<span class="proc-stat-label">without tests</span>' +
        `<span class="proc-stat-add">+${fmt(s.addNoTest)}</span>` +
        `<span class="proc-stat-del">−${fmt(s.delNoTest)}</span>`;
    }
  }

  function isOpen(id) {
    if (domThreadOpen.has(id)) return domThreadOpen.get(id);
    if (data?.threadOpen.has(id)) return data.threadOpen.get(id);
    return !(data && data.complete); // unknown thread: keep it visible unless the data is complete
  }

  const entryDigest = (entry) => entry.querySelector(SEL.reactFileAnchor)?.id.slice(5) || null;
  const digestPath = (digest) => data?.digestToPath.get(digest) || domDigestPath.get(digest) || null;
  const skipFile = (digest) => hideTests && isTestPath(digestPath(digest));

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

  // A file without open threads shows in full; only its resolved threads are hidden.
  function untrimRows(entry) {
    for (const row of $$(SEL.reactRow, entry)) clearProc(row);
    for (const m of $$(SEL.reactMarker, entry)) {
      const t = readMarker(m);
      if (t) setProc(m, isOpen(t.id) ? 'keep' : 'hide');
    }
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

    for (const entry of entries) {
      const digest = entryDigest(entry);
      const name = entry.querySelector(SEL.reactFileName)?.textContent.replace(/[\u200e\u200f]/g, '').trim();
      if (digest && name) domDigestPath.set(digest, name);
    }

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
    files.forEach((ids, d) => {
      if (!skipFile(d)) ids.forEach((id) => isOpen(id) && openIds.add(id));
    });

    // Every file stays visible. Files with open threads move to the top (CSS order) and are
    // trimmed to the lines around those threads; the rest follow in GitHub's order, in full.
    for (const entry of entries) {
      const digest = entryDigest(entry);
      setTest(entry, isTestPath(digestPath(digest)));

      const ids = (digest && files.get(digest)) || new Set();
      const rendered = !!entry.querySelector(SEL.reactRow);
      const first = !skipFile(digest) && [...ids].some(isOpen);
      setFirst(entry, first);
      clearProc(entry);

      if (first) {
        if (rendered) trimRows(entry);
        else if (enabled) autoLoadDiff(entry, digest);
      } else if (rendered) {
        untrimRows(entry);
      }
    }

    markTree();
    return { count: openIds.size, known: !!data };
  }

  // The file tree only changes for Hide tests: test files go, and so do folders left empty.
  function markTree() {
    const items = $$(SEL.reactTreeItem);
    const isDir = (li) => !!li.querySelector(SEL.reactTreeGroup);
    for (const li of items) {
      if (!isDir(li)) setTest(li, isTestPath(li.id));
    }
    for (const li of items.reverse()) {
      if (!isDir(li)) continue;
      const files = $$(SEL.reactTreeItem, li).filter((x) => !isDir(x));
      if (files.length) setTest(li, files.every((f) => f.dataset.procTest === 'hide'));
    }
  }

  // ---------------------------------------------------------------- Files tab, classic view

  function markClassicFiles() {
    let open = 0;
    for (const file of $$(SEL.classicFile)) {
      const isTest = isTestPath(file.dataset.tagsearchPath);
      setTest(file, isTest);
      const openThreads = hideTests && isTest ? [] : $$(SEL.openThread, file);
      open += openThreads.length;
      setFirst(file, openThreads.length > 0);
      const rows = $$(SEL.classicRow, file);
      if (!openThreads.length) {
        rows.forEach(clearProc);
        for (const t of $$(SEL.resolvedThread, file)) setProc(t, 'hide');
        continue;
      }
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
    let bar = document.getElementById('proc-bar');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'proc-bar';
      bar.innerHTML =
        '<div id="proc-empty">No open comments 🎉</div>' +
        '<div class="proc-buttons">' +
        '<button type="button" id="proc-tests" title="Hide test files and comments on them"></button>' +
        '<button type="button" id="proc-toggle" title="Show only unresolved review threads (Alt+Shift+O)">' +
        '<span class="proc-dot"></span><span class="proc-label">Open comments only</span><span class="proc-count">…</span>' +
        '</button></div>';
      bar.querySelector('#proc-toggle').addEventListener('click', toggleEnabled);
      bar.querySelector('#proc-tests').addEventListener('click', toggleTests);
      document.body.appendChild(bar);
    }
    return bar;
  }

  function updateUI({ count, known }) {
    const bar = ensureUI();
    const setText = (el, text) => {
      if (el.textContent !== text) el.textContent = text;
    };
    setText(bar.querySelector('.proc-count'), known ? String(count) : '…');
    setText(bar.querySelector('#proc-tests'), hideTests ? 'Tests hidden' : 'Hide tests');
    bar.querySelector('#proc-toggle').setAttribute('aria-pressed', String(enabled));
    bar.querySelector('#proc-tests').setAttribute('aria-pressed', String(hideTests));
    const empty = bar.querySelector('#proc-empty');
    const show = known && count === 0 ? '1' : '0';
    if (empty.dataset.show !== show) empty.dataset.show = show;
  }

  function removeUI() {
    document.getElementById('proc-bar')?.remove();
  }

  function applyClasses() {
    const onPr = !!pageInfo();
    document.documentElement.classList.toggle('proc-active', enabled && onPr);
    document.documentElement.classList.toggle('proc-tests', hideTests && onPr);
  }

  function toggleEnabled() {
    enabled = !enabled;
    applyClasses();
    chrome.storage.local.set({ [KEY_ENABLED]: enabled });
    if (enabled) window.scrollTo({ top: 0 });
    schedule();
  }

  function toggleTests() {
    hideTests = !hideTests;
    applyClasses();
    chrome.storage.local.set({ [KEY_TESTS]: hideTests });
    schedule();
  }

  // ---------------------------------------------------------------- main loop

  function reset() {
    for (const el of $$('[data-proc]')) clearProc(el);
    for (const el of $$('[data-proc-test]')) setTest(el, false);
    for (const el of $$('[data-proc-first]')) setFirst(el, false);
    data = null;
    loadingFor = null;
    domThreadOpen.clear();
    domFileThreads.clear();
    domDigestPath.clear();
    autoLoaded.clear();
  }

  function run() {
    const page = pageInfo();
    applyClasses();
    if (!page) {
      if (currentKey) {
        currentKey = null;
        reset();
        removeUI();
        stats = null;
        statsFor = null;
      }
      return;
    }
    if (page.key !== currentKey) {
      currentKey = page.key;
      reset();
    }
    loadStats(page);
    markStats(page);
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
  // Our own data-proc* attributes are not in the filter, so marking does not retrigger it.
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
    toggleEnabled();
  });

  // Keep every open GitHub tab in step.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (KEY_ENABLED in changes) enabled = !!changes[KEY_ENABLED].newValue;
    if (KEY_TESTS in changes) hideTests = !!changes[KEY_TESTS].newValue;
    schedule();
  });

  chrome.storage.local.get({ [KEY_ENABLED]: false, [KEY_TESTS]: false }, (v) => {
    enabled = !!v[KEY_ENABLED];
    hideTests = !!v[KEY_TESTS];
    run();
  });
})();
