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
  employeeNumber: string,
): void {
  switch (action.type) {
    case "addProjectRoleMember":
      state.projectRoleMembers.push({
        projectId,
        employeeNumber,
        role: action.role,
      });
      break;
    case "removeProjectRoleMember":
      state.projectRoleMembers = state.projectRoleMembers.filter(
        (entry) =>
          entry.projectId !== projectId ||
          entry.employeeNumber !== employeeNumber ||
          entry.role !== action.role,
      );
      break;
  }
}
