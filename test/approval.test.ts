import { test, expect } from "bun:test"
import { canApprove, canManageSeats, statusOnSchedule } from "../src/server/lib/approval.js"

test("only owners and approvers sign off", () => {
  expect(canApprove("owner")).toBe(true)
  expect(canApprove("approver")).toBe(true)
  expect(canApprove("editor")).toBe(false)
})

test("only an owner manages seats", () => {
  expect(canManageSeats("owner")).toBe(true)
  expect(canManageSeats("approver")).toBe(false)
  expect(canManageSeats("editor")).toBe(false)
})

test("an editor's schedule waits for approval", () => {
  expect(statusOnSchedule("editor")).toBe("pending_approval")
  expect(statusOnSchedule("approver")).toBe("scheduled")
  expect(statusOnSchedule("owner")).toBe("scheduled")
})
