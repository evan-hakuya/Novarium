/** 站内路径：以单个 / 开头。浏览器把 //host 和 /\host 当成别的站点，还会先去掉制表符和换行。 */
export const isSitePath = (path: string) => /^\/(?![/\\])/.test(path) && !/[\t\r\n]/.test(path);
