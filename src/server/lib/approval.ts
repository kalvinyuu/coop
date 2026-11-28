export type SocialRole = "owner" | "approver" | "editor"

// Owners and approvers may sign off on a post; editors may not.
export function canApprove(role: SocialRole): boolean {
  return role === "owner" || role === "approver"
}

export function canManageSeats(role: SocialRole): boolean {
  return role === "owner"
}

/** Scheduling is what gets approved. An editor's schedule waits; anyone else's goes out. */
export function statusOnSchedule(role: SocialRole): "scheduled" | "pending_approval" {
  return role === "editor" ? "pending_approval" : "scheduled"
}
