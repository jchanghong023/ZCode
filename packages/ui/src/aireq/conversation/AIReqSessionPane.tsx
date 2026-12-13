import { useCallback, useMemo } from "react";
import { useWorkspaceServicesResolution } from "@/hooks/useWorkspaceServices.js";
import type { ComposerToolsPort } from "../../v4/ConversationComposer.js";
import { SessionPane, type SessionPaneProps } from "../../v4/SessionPane.js";
import { useAIReq } from "../AIReqContext.js";
import { AIReqSketchButton } from "../tools/AIReqSketchButton.js";
import type { AIReqSketchButtonProps } from "../tools/contract.js";
import { AIReqClearDiscussionButton } from "./AIReqClearDiscussionButton.js";
import { AIReqVoiceInputButton } from "./AIReqVoiceInputButton.js";
import { useAIReqWorkspaceActive } from "../shell/AIReqWorkspaceActiveContext.js";

/** AIReq owns admission/selection; native v4 remains the only draft and message owner. */
export function AIReqSessionPane({
  showConversationAgents,
  ...props
}: SessionPaneProps & { showConversationAgents?: boolean }) {
  const aireq = useAIReq();
  const workspaceActive = useAIReqWorkspaceActive();
  const selection = aireq?.selection;
  const retrySession = aireq?.retrySession;
  const sessionId = props.sessionId;
  const businessSession =
    aireq?.selectionReady && sessionId !== null && aireq.session?.sessionId === sessionId;
  const callerBeforeReconnect = props.onBeforeReconnect;
  const onBeforeReconnect = useMemo<SessionPaneProps["onBeforeReconnect"]>(() => {
    // 私有 Skill 只重订自身的原生 lease；不能借当前提案恢复另一个会话。
    if (!businessSession || !selection || !retrySession || sessionId === null)
      return callerBeforeReconnect;
    return async (isCurrent) => {
      if (callerBeforeReconnect) await callerBeforeReconnect(isCurrent);
      if (!isCurrent()) return;
      await retrySession(selection, sessionId, isCurrent);
    };
  }, [businessSession, selection, retrySession, sessionId, callerBeforeReconnect]);
  const interactionEnabled = workspaceActive && (props.interactionEnabled ?? true);
  const { services, rpcReady } = useWorkspaceServicesResolution(
    props.workspacePath,
    props.remoteSessionId,
    props.workspaceIdentity,
  );
  const agent = services.zcodeAgentService;
  const conversationAgentView = useMemo<SessionPaneProps["conversationAgentView"]>(() => {
    if (!showConversationAgents || !businessSession || sessionId === null) return undefined;
    return {
      agent: rpcReady ? agent : null,
      target: {
        sessionId,
        workspacePath: props.workspacePath,
        workspaceIdentity: props.workspaceIdentity,
        remoteSessionId: props.remoteSessionId ?? undefined,
      },
    };
  }, [
    agent,
    businessSession,
    props.remoteSessionId,
    props.workspaceIdentity,
    props.workspacePath,
    rpcReady,
    sessionId,
    showConversationAgents,
  ]);
  const loadConversationCommands = useCallback(() => {
    if (!rpcReady) return;
    return agent.getConversationCommandCatalog({
      workspacePath: props.workspacePath,
      ...(props.workspaceIdentity ? { workspaceIdentity: props.workspaceIdentity } : {}),
      ...(sessionId ? { sessionId } : {}),
    });
  }, [agent, props.workspacePath, props.workspaceIdentity, rpcReady, sessionId]);
  const renderSketch = (port: ComposerToolsPort, dialog?: AIReqSketchButtonProps["dialog"]) => (
    <AIReqSketchButton
      key={JSON.stringify([props.workspaceIdentity ?? props.workspacePath, sessionId])}
      disabled={port.disabled}
      dialog={dialog}
      onAddFiles={port.addFiles}
      onReturnToComposer={port.focusInput}
    />
  );
  // 语音入口只属于两个业务讨论主输入器；换会话时换 key，旧识别的迟到结果不会进入新草稿。
  // 必须保留调用方已有的评审／插入原文工具，不能整段替换。
  const callerComposerTools = props.composerTools;
  const renderTools = useMemo(
    () =>
      businessSession
        ? (port: ComposerToolsPort) => (
            <>
              {callerComposerTools?.(port)}
              <AIReqVoiceInputButton
                key={JSON.stringify([props.workspaceIdentity ?? props.workspacePath, sessionId])}
                disabled={port.disabled}
                appendText={port.appendText}
                focusInput={port.focusInput}
              />
            </>
          )
        : callerComposerTools,
    [
      businessSession,
      callerComposerTools,
      props.workspaceIdentity,
      props.workspacePath,
      sessionId,
    ],
  );
  return (
    <SessionPane
      {...props}
      enableSlashAndAtPanels={false}
      predictionAcceptOnTab={!businessSession}
      showSubagentRecipient={Boolean(businessSession)}
      showTurnWork
      showToolFileSummary={businessSession}
      showOmpSessionStatus={businessSession && workspaceActive}
      retainReadOnlyComposer
      conversationAgentView={conversationAgentView}
      onBeforeReconnect={onBeforeReconnect}
      loadConversationCommands={loadConversationCommands}
      focused={workspaceActive && (props.focused ?? true)}
      interactionEnabled={interactionEnabled}
      autoFocusEnabled={workspaceActive && (props.autoFocusEnabled ?? true)}
      composerSketch={businessSession ? renderSketch : undefined}
      composerTools={renderTools}
      renderBeforeOmpSessionStatus={
        businessSession && showConversationAgents && aireq
          ? ({ snapshot, disabled }) => (
              <AIReqClearDiscussionButton
                snapshot={snapshot}
                disabled={disabled}
                onClear={(logEpoch, seq) => aireq.clearDiscussionHistory(sessionId, logEpoch, seq)}
              />
            )
          : undefined
      }
      composerTrailingTools={
        props.composerTrailingTools ?? (businessSession ? undefined : renderSketch)
      }
    />
  );
}
