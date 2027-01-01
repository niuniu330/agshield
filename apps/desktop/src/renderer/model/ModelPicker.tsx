/**
 * 聊天模型选择弹层（二级）：模型列表 + 思考强度。
 * 与模型设置面板共用同一份供应商/模型/思考档位定义（@agri/domain），不维护第二套表。
 */
import React from "react";
import { formatTokenCount, THINK_LEVELS, type ProviderConfig } from "@agri/domain";
import { useStore } from "../store";
import { Back, Check } from "../components/icons";

const THINK_LABELS: Record<(typeof THINK_LEVELS)[number], string> = { low: "低", mid: "中", high: "高" };

export function ModelPicker({ provider, onBack }: { provider: ProviderConfig | undefined; onBack: () => void }): React.ReactNode {
  const settings = useStore((s) => s.settings);
  const saveSettings = useStore((s) => s.saveSettings);
  if (!provider || !settings) return null;
  const ms = settings.model;
  const thinkIdx = THINK_LEVELS.indexOf(ms.think);
  return (
    <>
      <button
        className="backbtn"
        onClick={(e) => {
          e.stopPropagation();
          onBack();
        }}
      >
        <Back size={11} />
        返回
      </button>
      <div className="pgrp">{provider.name}</div>
      {provider.models.map((m) => {
        const on = ms.activeProviderId === provider.id && ms.activeModelId === m.id;
        const label = m.name?.trim() || m.id;
        return (
          <button
            key={m.id}
            className={`mitem ${on ? "on" : ""}`}
            title={m.name?.trim() ? `${m.name.trim()}（${m.id}）` : m.id}
            onClick={(e) => {
              e.stopPropagation();
              void saveSettings({ model: { activeProviderId: provider.id, activeModelId: m.id } });
            }}
          >
            <span className="mn">
              <b>{label}</b>
              {m.name?.trim() ? <small>{m.id}</small> : null}
            </span>
            <span className="wbadge">{formatTokenCount(m.contextWindow)}</span>
            <span className="ck">
              <Check size={17} />
            </span>
          </button>
        );
      })}
      <div className="mdiv" />
      <div className="mlab">思考强度</div>
      <div className="seg">
        {THINK_LEVELS.map((level, i) => (
          <button
            key={level}
            className={thinkIdx === i ? "on" : ""}
            onClick={(e) => {
              e.stopPropagation();
              void saveSettings({ model: { think: level } });
            }}
          >
            {THINK_LABELS[level]}
          </button>
        ))}
      </div>
      <div className="mnote">思考档位同时影响温度（低 0.2 / 中 0.4 / 高 0.7）并透传 reasoning_effort（低/中/高）；不支持的模型/端点会自动忽略 reasoning_effort。</div>
    </>
  );
}
