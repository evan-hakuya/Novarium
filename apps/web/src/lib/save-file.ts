/** 把浏览器里生成的文件存到所有者的设备。 */
export function saveFile(file: Blob, name: string) {
  const url = URL.createObjectURL(file);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  // 大文件写盘需要时间，过早释放会让部分浏览器下载失败。
  setTimeout(() => URL.revokeObjectURL(url), 10 * 60_000);
}
