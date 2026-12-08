import { useMemo, useState } from "react";
import type { ReactNode } from "react";
import { MarkerType, Panel, Position } from "@xyflow/react";
import type { Edge, Node } from "@xyflow/react";
import { Canvas } from "@/components/ai-elements/canvas.js";
import { Controls } from "@/components/ai-elements/controls.js";
import type { AIReqMaterialView } from "../contract.js";
import { readMaterialDependencies } from "../proposals/material-reader.js";

export function AIReqSrDependencyGraph({
  material,
  rows,
}: {
  material: AIReqMaterialView;
  rows: readonly { id: string; title: string }[];
}) {
  const scope = JSON.stringify([material.projectId, material.irId, material.path, material.sha256]);
  // 边 ID 会跨材料版本复用；切换材料时清除所选关系。
  const [selection, setSelection] = useState<{ scope: string; id?: string }>({ scope });
  if (selection.scope !== scope) setSelection({ scope });
  const selectedId = selection.scope === scope ? selection.id : undefined;
  const graph = useMemo(() => {
    const result = readMaterialDependencies(material, rows);
    const nodes: Node<{ label: ReactNode }>[] = [];
    const edges: Edge[] = [];
    if (!result.rows) return { nodes, edges, issue: result.issue, raw: result.raw };
    const entries = new Map(result.rows.map((row) => [row.srId, row]));
    const levels = new Map<string, number>();
    const level = (id: string): number => {
      const saved = levels.get(id);
      if (saved !== undefined) return saved;
      let depth = 0;
      for (const prerequisite of entries.get(id)!.prerequisites)
        depth = Math.max(depth, level(prerequisite) + 1);
      levels.set(id, depth);
      return depth;
    };
    const widths = new Map<number, number>();
    for (const row of result.rows) {
      const depth = level(row.srId);
      widths.set(depth, (widths.get(depth) ?? 0) + 1);
    }
    const columns = new Map<number, number>();
    const maxWidth = Math.max(1, ...widths.values());
    for (const row of result.rows) {
      const depth = levels.get(row.srId)!;
      const column = columns.get(depth) ?? 0;
      columns.set(depth, column + 1);
      const title = row.title;
      nodes.push({
        id: row.srId,
        position: { x: (column + (maxWidth - widths.get(depth)!) / 2) * 250, y: depth * 180 },
        sourcePosition: Position.Bottom,
        targetPosition: Position.Top,
        ariaLabel: `${row.srId}：${title}`,
        style: {
          width: 220,
          minHeight: 110,
          background: "var(--color-card)",
          color: "var(--color-foreground)",
          borderColor: "var(--color-border)",
          borderRadius: 8,
        },
        data: {
          label: (
            <div className="space-y-2 text-left">
              <p className="break-all font-mono text-ui-xs text-foreground-subtle">{row.srId}</p>
              <p className="break-words text-ui-sm font-medium">{title}</p>
            </div>
          ),
        },
      });
      for (const dependency of row.prerequisites)
        edges.push({
          id: JSON.stringify([dependency, row.srId]),
          source: dependency,
          target: row.srId,
          type: "smoothstep",
          ariaLabel: `${row.srId} 依赖 ${dependency}`,
          markerEnd: { type: MarkerType.ArrowClosed, color: "var(--color-foreground-subtle)" },
          style: { stroke: "var(--color-foreground-subtle)", strokeWidth: 2 },
          interactionWidth: 24,
        });
    }
    return { nodes, edges };
  }, [material, rows]);
  const selected = graph.edges.find((edge) => edge.id === selectedId);
  const edges = useMemo(
    () => graph.edges.map((edge) => ({ ...edge, selected: edge.id === selectedId })),
    [graph.edges, selectedId],
  );
  if (graph.issue)
    return (
      <section className="space-y-3" aria-label="SR 依赖原文件">
        <p role="alert" className="text-ui-sm text-destructive">
          {graph.issue} 以下为原始依赖文件。
        </p>
        <pre className="overflow-auto rounded-md border border-border bg-card p-3 font-mono text-ui-sm select-text">
          {graph.raw}
        </pre>
      </section>
    );
  if (!graph.nodes.length)
    return <p className="text-ui-sm text-foreground-subtle">此材料未记录 SR。</p>;
  return (
    <section className="space-y-3" aria-label="SR 依赖图" data-testid="sr-dependency-graph">
      {/* 操作说明是辅助信息，不使用弱元数据字号。 */}
      <p className="text-ui-sm leading-6 text-foreground-subtle">
        箭头从前置 SR 指向依赖它的 SR。可拖动平移、用按钮缩放；点击连线或聚焦后按
        Enter／空格查看依赖关系。
        {!graph.edges.length && "各 SR 无前置依赖，可独立安排。"}
      </p>
      <div className="h-[420px] min-w-0 overflow-hidden rounded-md border border-border">
        {/* 任意选择器中的双下划线须转义；再用重要 token 覆盖 React Flow 未分层样式，保证深色对比度。 */}
        <Canvas
          key={scope}
          className="[&_.react-flow\_\_attribution]:bg-background! [&_.react-flow\_\_attribution_a]:text-foreground-subtle!"
          nodes={graph.nodes}
          edges={edges}
          nodesDraggable={false}
          nodesConnectable={false}
          edgesReconnectable={false}
          deleteKeyCode={null}
          selectionOnDrag={false}
          panOnDrag
          // 共享画布默认截获滚轮平移；此处交还材料面板，保留拖动和按钮缩放。
          panOnScroll={false}
          zoomOnScroll={false}
          preventScrolling={false}
          edgesFocusable
          multiSelectionKeyCode={null}
          minZoom={0.1}
          maxZoom={2}
          fitViewOptions={{ padding: 0.2, maxZoom: 1 }}
          ariaLabelConfig={{
            "controls.ariaLabel": "依赖图视图控制",
            "controls.zoomIn.ariaLabel": "放大",
            "controls.zoomOut.ariaLabel": "缩小",
            "controls.fitView.ariaLabel": "适应视图",
            "edge.a11yDescription.default": "按 Enter 或空格查看依赖关系，按 Escape 清除选择。",
          }}
          // 键盘选边不会触发 onEdgeClick；统一接收受支持的选择变更，由本组件唯一持有选择。
          onEdgesChange={(changes) => {
            const selectedChange = changes.find(
              (change) => change.type === "select" && change.selected,
            );
            if (selectedChange?.type === "select") {
              setSelection({ scope, id: selectedChange.id });
            } else if (
              changes.some(
                (change) =>
                  change.type === "select" && !change.selected && change.id === selectedId,
              )
            ) {
              setSelection({ scope });
            }
          }}
          onPaneClick={() => setSelection({ scope })}
        >
          <Controls showInteractive={false} />
          {/* 在画布内显示所选关系，避免矮视口裁掉说明。 */}
          {selected && (
            <Panel
              position="top-right"
              role="status"
              aria-label="SR 依赖关系"
              className="nowheel nopan m-3! max-w-[calc(100%-1.5rem)] rounded-md border border-border bg-card p-3 text-ui-sm shadow-sm"
            >
              <p className="break-words">
                <span className="break-all font-mono">{selected.target}</span> 依赖{" "}
                <span className="break-all font-mono">{selected.source}</span>
              </p>
            </Panel>
          )}
        </Canvas>
      </div>
    </section>
  );
}
