export interface ByteRange {
  offset: number;
  length: number;
}

// 书文件的存储接口。业务代码只依赖这个接口，不直接调用 R2 或文件系统。
export interface StorageProvider {
  put(key: string, data: Uint8Array | ReadableStream<Uint8Array>): Promise<void>;
  get(key: string, range?: ByteRange): Promise<ReadableStream<Uint8Array> | null>;
  delete(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
  /** 对象的字节数；对象不存在时返回 null。 */
  size(key: string): Promise<number | null>;
  /** 逐个列出键名以 prefix 开头的对象与字节数，用于统计占用空间。 */
  list(prefix: string): AsyncIterable<{ key: string; size: number }>;
}
