(() => {
  const endpoint = window.LSConfig?.sharedLearningUrl?.trim();
  if (!endpoint) return;

  const dialog = document.querySelector('#missionTransition');
  const title = document.querySelector('#missionTransitionTitle');
  const pendingKey = 'lastSignal.shared.pending:' + endpoint;
  const MERGE_ID_LIMIT = 40;
  const WARM_INTERVAL = 10 * 60 * 1000;
  let busy = false;
  // Local memory as it was before the matches that still have to be shared.
  let base = null;
  // Set while a save is unconfirmed: { id, base }. Kept across page loads.
  let pending = readPending();

  dialog.addEventListener('cancel', (event) => event.preventDefault());
  for (const type of ['keydown', 'keyup', 'pointerdown', 'pointerup', 'click']) {
    window.addEventListener(type, (event) => {
      if (!busy) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    }, true);
  }

  async function duringTransition(message, operation) {
    busy = true;
    try {
      title.textContent = message;
      dialog.showModal();
      await operation();
    } catch (error) {
      console.warn('LAST SIGNAL data request failed', error);
    } finally {
      dialog.close();
      busy = false;
    }
  }

  const localMemory = () => JSON.parse(window.LSLearning.exportData());

  function readPending() {
    try {
      // Older versions stored only '1', which does not say what is unsent.
      const saved = JSON.parse(localStorage.getItem(pendingKey) || 'null');
      return saved?.id && saved.base ? saved : null;
    } catch {
      return null;
    }
  }

  function setPending(value) {
    pending = value;
    try {
      if (value) localStorage.setItem(pendingKey, JSON.stringify(value));
      else localStorage.removeItem(pendingKey);
    } catch {}
  }

  async function fetchShared() {
    const response = await fetch(endpoint, {
      cache: 'no-store',
      signal: AbortSignal.timeout(12000)
    });
    if (!response.ok) throw new Error('Read failed: HTTP ' + response.status);
    return response.json();
  }

  // The reply to a save can be lost although the save itself succeeded.
  const alreadySaved = (shared) =>
    !!pending && !!shared.mergeIds?.includes(pending.id);

  function load() {
    return duringTransition('降下地点へ移動中', async () => {
      base = localMemory();
      const shared = await fetchShared();
      if (alreadySaved(shared)) setPending(null);
      const next = pending
        ? window.LSLearning.mergeSnapshots(shared, pending.base, base)
        : shared;
      window.LSLearning.importData(next);
      base = localMemory();
      // Still unsent, but now expressed against the version just downloaded.
      if (pending) {
        delete shared.mergeIds;
        setPending({ id: pending.id, base: shared });
      }
    });
  }

  function publish() {
    return duringTransition('区域から離脱中', async () => {
      const local = localMemory();
      if (!pending) setPending({ id: crypto.randomUUID(), base: base ?? local });
      for (let attempt = 0; ; attempt++) {
        const shared = await fetchShared();
        if (alreadySaved(shared))
          setPending({ id: crypto.randomUUID(), base: base ?? local });
        // Never replace the shared memory: add only what this device learned.
        const merged = window.LSLearning.mergeSnapshots(
          shared,
          pending.base,
          local
        );
        // A fresh ID per upload, so a later, larger upload is not mistaken for this one.
        const id = crypto.randomUUID();
        setPending({ id, base: pending.base });
        merged.mergeIds = [...(shared.mergeIds ?? []), id].slice(-MERGE_ID_LIMIT);
        merged.mergedFrom = shared.updatedAt;
        merged.updatedAt = Math.max(Date.now(), shared.updatedAt + 1);
        const response = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(merged),
          signal: AbortSignal.timeout(20000)
        });
        // Another device saved in between: merge again onto its version.
        if (response.status === 409 && attempt < 2) continue;
        if (!response.ok) throw new Error('Write failed: HTTP ' + response.status);
        setPending(null);
        window.LSLearning.importData(merged);
        break;
      }
    }).finally(() => {
      base = localMemory();
    });
  }

  // The save service sleeps when idle and needs about a minute to wake, longer than
  // a player should wait. Wake it from the title screen and keep it awake in a match.
  function warm() {
    if (!document.hidden) fetch(endpoint, { cache: 'no-store' }).catch(() => {});
  }
  warm();
  setInterval(warm, WARM_INTERVAL);

  window.LSSharedLearning = { get busy() { return busy; }, load, publish };
})();
