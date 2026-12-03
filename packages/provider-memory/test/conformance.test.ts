import { trackerConformance } from "@kworum-sdlc/conformance";
import { MemoryProvider } from "@kworum-sdlc/provider-memory";

trackerConformance("memory", () => {
  const tracker = new MemoryProvider({ currentUser: { login: "tester-user" } });
  return { tracker, assignee: { login: "someone" } };
});
