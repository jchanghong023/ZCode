import type { AIReqCommand } from "@zcode/services/aireq";
import type { WorkflowState } from "./workflow-state.js";

/** Mutates only the transaction supplied by the unique workflow owner. */
export function applyProposalMutation(
  state: WorkflowState,
  action: Extract<
    AIReqCommand,
    {
      type: "addProjectRoleMember" | "removeProjectRoleMember";
    }
  >,
  projectId: string,
): void {
  switch (action.type) {
    case "addProjectRoleMember":
      state.projectRoleMembers.push({
        projectId,
        employeeId: action.employeeId,
        role: action.role,
      });
      break;
    case "removeProjectRoleMember":
      state.projectRoleMembers = state.projectRoleMembers.filter(
        (entry) =>
          entry.projectId !== projectId ||
          entry.employeeId !== action.employeeId ||
          entry.role !== action.role,
      );
      break;
  }
}
