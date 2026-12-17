import { test, expect } from "@playwright/test";
import { draftRoleFromWorkReq, suggestRoleQuestions } from "@/lib/ai";

// Pure logic, no server/DB/browser needed -- these don't take a `page` fixture. Stubs
// global.fetch to simulate Claude's tool-call response omitting a field its own schema marked
// "required" (seen in production: a thin work req came back with no `questions` array at all,
// which crashed with "Cannot read properties of undefined (reading 'filter')" before this fix).
// A tool's input_schema is a hint to the model, not an enforced contract, so this can happen for
// real -- draftRoleFromWorkReq and friends must degrade gracefully instead of throwing.

function stubClaudeResponse(input: Record<string, unknown>) {
  const original = global.fetch;
  global.fetch = (async () =>
    new Response(JSON.stringify({ content: [{ type: "tool_use", name: "return_result", input }] }), { status: 200 })) as typeof fetch;
  return () => {
    global.fetch = original;
  };
}

test.beforeEach(() => {
  process.env.ANTHROPIC_API_KEY = "test-key-for-stubbed-fetch";
});

test("draftRoleFromWorkReq degrades to no questions, rather than crashing, when Claude's response omits the questions array", async () => {
  const restore = stubClaudeResponse({ description: "A great role for the right person." });
  try {
    const result = await draftRoleFromWorkReq("Marketing Manager", "Social media, content, Lagos-based.");
    expect(result.description).toBe("A great role for the right person.");
    expect(result.questions).toEqual([]);
  } finally {
    restore();
  }
});

test("draftRoleFromWorkReq doesn't crash when the description itself is missing too", async () => {
  const restore = stubClaudeResponse({});
  try {
    const result = await draftRoleFromWorkReq("Marketing Manager", "Social media, content, Lagos-based.");
    expect(result.description).toBe("");
    expect(result.questions).toEqual([]);
  } finally {
    restore();
  }
});

test("suggestRoleQuestions returns an empty list rather than crashing when Claude's response omits the questions array", async () => {
  const restore = stubClaudeResponse({});
  try {
    const result = await suggestRoleQuestions("Marketing Manager", "A role in marketing.");
    expect(result).toEqual([]);
  } finally {
    restore();
  }
});
