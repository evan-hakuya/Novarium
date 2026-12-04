import { useEffect, useRef, useState } from "react";
import type { ProcessOptions } from "@novarium/core";
import { MAX_UPLOAD_BYTES } from "@/api/books";
import { createProcessWorker, SUPERSEDED, WORKER_STALE, type ProcessedVersion } from "@/lib/process";

/** 一次整理的结果，连同生成它的整理选项。保存时版本记录这份选项。 */
export interface Preview {
  version: ProcessedVersion;
  options: ProcessOptions;
}

/**
 * 预览整理结果。options 是正在编辑的整理选项；改动后重新整理，结果到达前继续显示上一次的预览。
 * 只采用最近一次整理的结果。
 */
export function useProcessPreview() {
  const [options, setOptions] = useState<ProcessOptions | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const runId = useRef(0);
  // 每个页面一个常驻 Worker：手动修改后再整理时不用重新发送和清洗原稿（#235）。
  const worker = useRef<ReturnType<typeof createProcessWorker> | null>(null);
  // 卸载后迟到的整理（如异步回调里的 run）不再新建 Worker，免得原稿一直留在内存里。
  const unmounted = useRef(false);
  useEffect(() => {
    unmounted.current = false;
    return () => {
      unmounted.current = true;
      worker.current?.terminate();
      worker.current = null;
    };
  }, []);

  async function run(bytes: ArrayBuffer, opts: ProcessOptions) {
    if (unmounted.current) return;
    const id = ++runId.current;
    setOptions(opts);
    setProcessing(true);
    setError(null);
    try {
      worker.current ??= createProcessWorker();
      const version = await worker.current.process(bytes, opts);
      if (id !== runId.current) return;
      if (version.text.byteLength > MAX_UPLOAD_BYTES) {
        setError("整理后的正文超过 100 MB 上限。");
        setPreview(null);
        return;
      }
      setPreview({ version, options: opts });
    } catch (e) {
      if (e instanceof Error && e.message === SUPERSEDED) return;
      // 整理出错时的原始报错对所有者没有用，只写到控制台。
      console.error(e);
      const stale = e instanceof Error && e.message === WORKER_STALE;
      if (id === runId.current) setError(stale ? WORKER_STALE : "整理没有完成，可以调整整理选项（例如本书章节正则）后再试。");
    } finally {
      if (id === runId.current) setProcessing(false);
    }
  }

  function reset() {
    runId.current++;
    worker.current?.terminate();
    worker.current = null;
    setOptions(null);
    setPreview(null);
    setProcessing(false);
    setError(null);
  }

  /** 只改整理选项中的记录（如忽略的异常），不影响整理结果，因此不重新整理。 */
  function patchOptions(next: ProcessOptions) {
    setOptions(next);
    setPreview((p) => (p ? { ...p, options: next } : p));
  }

  return { options, preview, processing, error, setError, run, reset, patchOptions };
}
