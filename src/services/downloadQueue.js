const configuredLimit = Number.parseInt(process.env.DOWNLOAD_QUEUE_LIMIT || "1000", 10);
const MAX_PENDING = Number.isInteger(configuredLimit) && configuredLimit > 0
  ? configuredLimit
  : 1000;

export function createDownloadQueue({ maxPending = 1000 } = {}) {
  if (!Number.isInteger(maxPending) || maxPending < 1) {
    throw new TypeError("maxPending deve ser um inteiro maior que zero");
  }

  const queue = [];
  let draining = false;

  async function drainQueue() {
    if (draining) return;
    draining = true;

    try {
      while (queue.length > 0) {
        const job = queue.shift();
        try {
          job.resolve(await job.task());
        } catch (error) {
          job.reject(error);
        }
      }
    } finally {
      draining = false;
      if (queue.length > 0) void drainQueue();
    }
  }

  function enqueue(task) {
    if (typeof task !== "function") {
      throw new TypeError("A tarefa de download deve ser uma função");
    }

    if (queue.length >= maxPending) {
      const error = new Error("Fila de downloads do bot cheia. Tente novamente mais tarde.");
      error.code = "DOWNLOAD_QUEUE_FULL";
      return Promise.reject(error);
    }

    return new Promise((resolve, reject) => {
      queue.push({ task, resolve, reject });
      void drainQueue();
    });
  }

  return {
    enqueue,
    getStatus() {
      return {
        pending: queue.length,
        running: draining ? 1 : 0
      };
    }
  };
}

const downloadQueue = createDownloadQueue({ maxPending: MAX_PENDING });

export function enqueueDownload(task) {
  return downloadQueue.enqueue(task);
}

export function getDownloadQueueStatus() {
  return downloadQueue.getStatus();
}
