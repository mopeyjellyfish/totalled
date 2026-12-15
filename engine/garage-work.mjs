// Network requests can run during camera travel. Give the main thread a
// quiet interval after landing for the next click, then admit one build
// step after each paint. Selected cars and race launch bypass the queue.
export function createGarageWorkQueue(post = fn => setTimeout(fn, 0)) {
  const waiting = [];
  let resumeAt = 0;
  let pending = false;
  function release(manifest) {
    for (let i = 0; i < waiting.length;) {
      if (manifest && waiting[i].manifest !== manifest) {
        i++;
        continue;
      }
      waiting.splice(i, 1)[0].resolve();
    }
  }
  return {
    wait(manifest, texture = false) {
      return new Promise(resolve => waiting.push({ resolve, manifest, texture }));
    },
    release,
    afterFrame(now, moving, launching = false) {
      if (launching) resumeAt = 0;
      if (moving()) resumeAt = now + 350;
      if (!waiting.length || pending || now < resumeAt) return;
      pending = true;
      post(() => {
        pending = false;
        // Input may have redirected the camera between paint and this task.
        if (now < resumeAt || moving() || !waiting.length) return;
        const first = waiting.shift();
        first.resolve();
        // During rollout a worker texture decode can overlap a scene build.
        // Preserve FIFO within each group, and never drain a burst of either.
        if (launching) {
          const other = waiting.findIndex(item => item.texture !== first.texture);
          if (other >= 0) waiting.splice(other, 1)[0].resolve();
        }
      });
    },
  };
}
