/**
 * 应用图标：Agshield 品牌线性图标集（PNG alpha 作为蒙版，颜色跟随 currentColor，适配明暗主题与激活态）。
 * 图标集之外的通用操作（加号 / 关闭 / 箭头 / 编辑 / 删除 / 收藏 / 闪电等）仍为内联 SVG 线性图标。
 */
import React from "react";
import alertUrl from "../assets/icons/alert.png";
import bannedRedlineUrl from "../assets/icons/banned-redline.png";
import brandLeafUrl from "../assets/icons/brand-leaf.png";
import cameraUrl from "../assets/icons/camera.png";
import chatThreadUrl from "../assets/icons/chat-thread.png";
import checkConfirmUrl from "../assets/icons/check-confirm.png";
import copyActionUrl from "../assets/icons/copy-action.png";
import cropCitrusUrl from "../assets/icons/crop-citrus.png";
import cropMaizeUrl from "../assets/icons/crop-maize.png";
import cropPackUrl from "../assets/icons/crop-pack.png";
import cropRiceUrl from "../assets/icons/crop-rice.png";
import cropTomatoUrl from "../assets/icons/crop-tomato.png";
import cropWheatUrl from "../assets/icons/crop-wheat.png";
import dashboardChartUrl from "../assets/icons/dashboard-chart.png";
import degradeNoticeUrl from "../assets/icons/degrade-notice.png";
import diagnosisCardUrl from "../assets/icons/diagnosis-card.png";
import docFileUrl from "../assets/icons/doc-file.png";
import eyeLiveUrl from "../assets/icons/eye-live.png";
import feedbackDislikeUrl from "../assets/icons/feedback-dislike.png";
import feedbackLikeUrl from "../assets/icons/feedback-like.png";
import gaugeEnvUrl from "../assets/icons/gauge-env.png";
import generalSlidersUrl from "../assets/icons/general-sliders.png";
import globeWebUrl from "../assets/icons/globe-web.png";
import imageEvidenceUrl from "../assets/icons/image-evidence.png";
import infoAboutUrl from "../assets/icons/info-about.png";
import keyboardUrl from "../assets/icons/keyboard.png";
import knowledgeBookUrl from "../assets/icons/knowledge-book.png";
import mcpServerUrl from "../assets/icons/mcp-server.png";
import memoryCaseUrl from "../assets/icons/memory-case.png";
import memoryProposalUrl from "../assets/icons/memory-proposal.png";
import modelLayersUrl from "../assets/icons/model-layers.png";
import newChatUrl from "../assets/icons/new-chat.png";
import preventionSprayUrl from "../assets/icons/prevention-spray.png";
import privacyLockUrl from "../assets/icons/privacy-lock.png";
import retryActionUrl from "../assets/icons/retry-action.png";
import searchUrl from "../assets/icons/search.png";
import sendUrl from "../assets/icons/send.png";
import sensorUrl from "../assets/icons/sensor.png";
import settingsGearUrl from "../assets/icons/settings-gear.png";
import skillMarketUrl from "../assets/icons/skill-market.png";
import stopGenerateUrl from "../assets/icons/stop-generate.png";
import themeSunUrl from "../assets/icons/theme-sun.png";
import thinkSparkUrl from "../assets/icons/think-spark.png";
import uploadImageUrl from "../assets/icons/upload-image.png";

export interface IconProps {
  size?: number;
  /** 保留旧签名：位图图标不使用描边宽度。 */
  strokeWidth?: number;
  className?: string;
  style?: React.CSSProperties;
}

/** 蒙版图标：以 PNG alpha 为形状，用 currentColor 填色。 */
function Mask({ url, size, className, style }: IconProps & { url: string }): React.ReactNode {
  return (
    <span
      aria-hidden="true"
      className={className ? `ic ${className}` : "ic"}
      style={{ width: size, height: size, WebkitMaskImage: `url(${url})`, maskImage: `url(${url})`, ...style }}
    />
  );
}

type IconComponent = ((props: IconProps) => React.ReactNode) & { displayName?: string };

function icon(url: string, defaultSize: number, baseStyle?: React.CSSProperties): IconComponent {
  const Icon: IconComponent = ({ size = defaultSize, className, style }) => (
    <Mask url={url} size={size} className={className} style={baseStyle ? { ...baseStyle, ...style } : style} />
  );
  Icon.displayName = url.split("/").pop()?.replace(".png", "");
  return Icon;
}

/* ---------- 品牌与导航 ---------- */
export const Leaf = icon(brandLeafUrl, 17);
export const NewChat = icon(newChatUrl, 17);
export const Book = icon(knowledgeBookUrl, 17);
export const Market = icon(skillMarketUrl, 17);
export const Search = icon(searchUrl, 15);
export const Gear = icon(settingsGearUrl, 17);
export const ChatThread = icon(chatThreadUrl, 16);

/* ---------- 输入与数据 ---------- */
export const ImageIcon = icon(uploadImageUrl, 15);
export const SensorIcon = icon(sensorUrl, 15);
export const CameraIcon = icon(cameraUrl, 15);
export const Send = icon(sendUrl, 16);
export const Chart = icon(dashboardChartUrl, 15);
export const GaugeEnv = icon(gaugeEnvUrl, 15);
export const GlobeWeb = icon(globeWebUrl, 15);
export const Alert = icon(alertUrl, 15);

/* ---------- 诊断业务 ---------- */
export const DiagnosisCard = icon(diagnosisCardUrl, 15);
export const PreventionSpray = icon(preventionSprayUrl, 15);
export const BannedRedline = icon(bannedRedlineUrl, 15);
export const ImageEvidence = icon(imageEvidenceUrl, 15);
export const MemoryCase = icon(memoryCaseUrl, 17);
export const MemoryProposal = icon(memoryProposalUrl, 17);
export const DegradeNotice = icon(degradeNoticeUrl, 15);

/* ---------- 设置 ---------- */
export const ModelLayers = icon(modelLayersUrl, 17);
export const CropPack = icon(cropPackUrl, 17);
export const McpServer = icon(mcpServerUrl, 17);
export const Lock = icon(privacyLockUrl, 17);
export const Info = icon(infoAboutUrl, 17);
export const Keyboard = icon(keyboardUrl, 17);
export const ThemeSun = icon(themeSunUrl, 17);
export const Sliders = icon(generalSlidersUrl, 17);

/* ---------- 操作与工具行 ---------- */
export const EyeLive = icon(eyeLiveUrl, 16);
export const ThinkSpark = icon(thinkSparkUrl, 15);
export const FileIcon = icon(docFileUrl, 15, { color: "var(--fg-2)", flex: "none" });
export const Check = icon(checkConfirmUrl, 15);
export const StopGenerate = icon(stopGenerateUrl, 15);
export const CopyAction = icon(copyActionUrl, 16);
export const RetryAction = icon(retryActionUrl, 16);
export const FeedbackLike = icon(feedbackLikeUrl, 16);
export const FeedbackDislike = icon(feedbackDislikeUrl, 16);

const CROP_URLS: Record<string, string> = {
  水稻: cropRiceUrl,
  小麦: cropWheatUrl,
  玉米: cropMaizeUrl,
  番茄: cropTomatoUrl,
  柑橘: cropCitrusUrl,
};

/** 作物包图标（按 crop 映射，缺省品牌叶片）。 */
export function CropIcon({ crop, size = 18, className, style }: IconProps & { crop: string }): React.ReactNode {
  return <Mask url={CROP_URLS[crop] ?? brandLeafUrl} size={size} className={className} style={style} />;
}

/* ---------- 通用操作（图标集外，内联 SVG） ---------- */
export function Plus({ size = 15, strokeWidth = 1.8 }: { size?: number; strokeWidth?: number }): React.ReactNode {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round">
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

export function ChevR({ size = 12, strokeWidth = 2.4 }: { size?: number; strokeWidth?: number }): React.ReactNode {
  return (
    <svg className="chev" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round">
      <path d="m9 18 6-6-6-6" />
    </svg>
  );
}

export function ChevD({ size = 12, strokeWidth = 2 }: { size?: number; strokeWidth?: number }): React.ReactNode {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round">
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

export function PaneToggle({ size = 15 }: { size?: number }): React.ReactNode {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round">
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M15 4v16" />
    </svg>
  );
}

/** 右栏收起态下的「展开右栏」图标（面板 + 右移箭头，参照 ZCode 侧栏切换语义）。 */
export function PaneOpen({ size = 15 }: { size?: number }): React.ReactNode {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M15 4v16" />
      <path d="m9.5 9-3 3 3 3" />
    </svg>
  );
}

export function Back({ size = 11 }: { size?: number }): React.ReactNode {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round">
      <path d="M19 12H5M12 19l-7-7 7-7" />
    </svg>
  );
}

export function X({ size = 11, strokeWidth = 2.4 }: { size?: number; strokeWidth?: number }): React.ReactNode {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round">
      <path d="M6 6l12 12M18 6 6 18" />
    </svg>
  );
}

export function Star({ size = 14, filled }: { size?: number; filled: boolean }): React.ReactNode {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill={filled ? "currentColor" : "none"} stroke="currentColor" strokeWidth={1.8} strokeLinejoin="round">
      <path d="m12 2 3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2Z" />
    </svg>
  );
}

export function Bolt({ size = 13, strokeWidth = 1.8 }: { size?: number; strokeWidth?: number }): React.ReactNode {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round">
      <path d="M13 2 3 14h7l-1 8 10-12h-7l1-8Z" />
    </svg>
  );
}

export function Edit({ size = 13, strokeWidth = 1.8 }: { size?: number; strokeWidth?: number }): React.ReactNode {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round">
      <path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
    </svg>
  );
}

export function Trash({ size = 13, strokeWidth = 1.8 }: { size?: number; strokeWidth?: number }): React.ReactNode {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2m3 0v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6h14Z" />
    </svg>
  );
}
