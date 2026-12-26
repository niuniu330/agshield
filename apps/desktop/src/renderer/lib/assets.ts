/** 会话资产 URL（agri-asset:// 协议：sha256 内容寻址，不暴露文件路径）。 */
export function assetUrl(assetId: string): string {
  return `agri-asset://${assetId}/${assetId}`;
}
