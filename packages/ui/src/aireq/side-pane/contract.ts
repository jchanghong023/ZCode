import type { AIReqSelection } from "../contract.js";

export interface AIReqSidePaneRequest {
  kind?: "original";
  initialPath?: string;
  initialVersion?: number;
  selection: AIReqSelection;
  releaseId: string;
  title: string;
}
export interface AIReqSidePaneTab extends AIReqSidePaneRequest {
  id: string;
  openSequence: number;
}
export interface AIReqSidePaneController {
  scopeKey: string;
  tabs: AIReqSidePaneTab[];
  activeTab?: AIReqSidePaneTab;
  isOpen: boolean;
  fullView: boolean;
  recentClosed: AIReqSidePaneTab[];
  /** 普通入口沿用当前范围；总览入口可在导航接纳后指定目标 Release。 */
  open(target: AIReqSidePaneRequest, destinationRelease?: string): void;
  activate(id: string): void;
  close(id: string, options?: { others?: boolean }): void;
  closeAll(): void;
  restore(id: string): void;
  reorder(from: string, to: string): void;
  expand(): void;
  collapse(): void;
  toggleFullView(): void;
}
