/** GitHubProvider against a small in-process fake of the REST client (no network). */
import { describe, expect, it } from "vitest";
import type { Octokit } from "@octokit/rest";
import { GitHubProvider } from "@kworum-sdlc/provider-github";
import { trackerConformance } from "@kworum-sdlc/conformance";

interface FakeIssue {
  id: number;
  number: number;
  title: string;
  body: string | null;
  state: "open" | "closed";
  state_reason?: string | null;
  labels: { name: string }[];
  assignees: { login: string }[];
  user: { login: string };
  created_at: string;
  updated_at: string;
  html_url: string;
}

/** Just enough of Octokit for the tracker side of the provider. */
function fakeGitHub(me = "octo-user") {
  const issues: FakeIssue[] = [];
  const events: Record<number, { event: string; created_at: string; actor: { login: string }; label?: { name: string }; assignee?: { login: string } }[]> = {};
  const subIssues: Record<number, number[]> = {};
  const comments: Record<number, string[]> = {};
  const createParams: { labels?: string[]; assignees?: string[] }[] = [];
  const files: Record<string, string> = {};
  const contentRequests: { path: string; ref?: string }[] = [];
  const pulls: { head: string; base: string; title: string; body: string }[] = [];
  const reviewRequests: { pull_number: number; reviewers: string[] }[] = [];
  const reviews: { pull_number: number; event: string; body: string }[] = [];
  let clock = 0;
  const now = () => new Date(Date.UTC(2026, 0, 1, 0, 0, clock++)).toISOString();
  const find = (n: number) => {
    const i = issues.find((x) => x.number === n);
    if (!i) throw Object.assign(new Error("Not Found"), { status: 404 });
    return i;
  };
  const log = (n: number, e: Omit<(typeof events)[number][number], "created_at" | "actor">) =>
    (events[n] ??= []).push({ ...e, created_at: now(), actor: { login: me } });
  const setLabels = (i: FakeIssue, names: string[]) => {
    const before = i.labels.map((l) => l.name);
    for (const n of before) if (!names.includes(n)) log(i.number, { event: "unlabeled", label: { name: n } });
    for (const n of names) if (!before.includes(n)) log(i.number, { event: "labeled", label: { name: n } });
    i.labels = names.map((name) => ({ name }));
  };
  const setAssignees = (i: FakeIssue, logins: string[]) => {
    for (const a of i.assignees) if (!logins.includes(a.login)) log(i.number, { event: "unassigned", assignee: a });
    for (const l of logins) if (!i.assignees.some((a) => a.login === l)) log(i.number, { event: "assigned", assignee: { login: l } });
    i.assignees = logins.map((login) => ({ login }));
  };

  const listForRepo = async (p: { labels?: string; assignee?: string }) => {
    const want = p.labels?.split(",") ?? [];
    return {
      data: issues.filter(
        (i) =>
          want.every((w) => i.labels.some((l) => l.name === w)) &&
          (!p.assignee || (p.assignee === "none" ? i.assignees.length === 0 : i.assignees.some((a) => a.login === p.assignee))),
      ),
    };
  };
  const listEvents = async (p: { issue_number: number }) => ({ data: events[p.issue_number] ?? [] });

  const octokit = {
    issues: {
      create: async (p: { title: string; body: string; labels?: string[]; assignees?: string[] }) => {
        const n = issues.length + 1;
        const at = now();
        const issue: FakeIssue = {
          id: 1000 + n, number: n, title: p.title, body: p.body, state: "open", labels: [], assignees: [],
          user: { login: me }, created_at: at, updated_at: at, html_url: `https://github.com/o/r/issues/${n}`,
        };
        issues.push(issue);
        createParams.push(p);
        // Like real GitHub: labels/assignees given on create are applied by a background job, so
        // their events are recorded after whatever the caller does next.
        if (p.labels?.length || p.assignees?.length) {
          setTimeout(() => {
            setLabels(issue, [...issue.labels.map((l) => l.name), ...(p.labels ?? [])]);
            setAssignees(issue, p.assignees ?? []);
          }, 0);
        }
        return { data: issue };
      },
      get: async (p: { issue_number: number }) => ({ data: structuredClone(find(p.issue_number)) }),
      update: async (p: { issue_number: number; title?: string; body?: string; state?: "open" | "closed"; state_reason?: string; labels?: string[]; assignees?: string[] }) => {
        const i = find(p.issue_number);
        if (p.title) i.title = p.title;
        if (p.body !== undefined) i.body = p.body;
        if (p.state) {
          i.state = p.state;
          i.state_reason = p.state_reason ?? null;
        }
        if (p.labels) setLabels(i, p.labels);
        if (p.assignees) setAssignees(i, p.assignees);
        return { data: i };
      },
      setLabels: async (p: { issue_number: number; labels: string[] }) => {
        setLabels(find(p.issue_number), p.labels);
        return { data: [] };
      },
      createComment: async (p: { issue_number: number; body: string }) => {
        (comments[p.issue_number] ??= []).push(p.body);
        return { data: {} };
      },
      listForRepo,
      listEvents,
      listComments: async (p: { issue_number: number }) => ({
        data: (comments[p.issue_number] ?? []).map((body, i) => ({ body, user: { login: me }, created_at: new Date(Date.UTC(2026, 0, 2, 0, 0, i)).toISOString() })),
      }),
    },
    users: { getAuthenticated: async () => ({ data: { login: me, name: null } }) },
    repos: {
      getContent: async (p: { path: string; ref?: string }) => {
        contentRequests.push(p);
        const text = files[p.path];
        if (text === undefined) throw Object.assign(new Error("Not Found"), { status: 404 });
        return { data: { type: "file", encoding: "base64", content: Buffer.from(text).toString("base64") } };
      },
    },
    pulls: {
      create: async (p: { head: string; base: string; title: string; body: string }) => {
        pulls.push(p);
        return { data: { number: 100 + pulls.length, html_url: `https://github.com/o/r/pull/${100 + pulls.length}`, user: { login: me } } };
      },
      createReview: async (p: { pull_number: number; event: string; body: string }) => {
        reviews.push(p);
        return { data: {} };
      },
      requestReviewers: async (p: { pull_number: number; reviewers: string[] }) => {
        if (p.reviewers.includes("outsider")) throw Object.assign(new Error("not a collaborator"), { status: 422 });
        reviewRequests.push(p);
        return { data: {} };
      },
    },
    request: async (route: string, p: { issue_number: number; sub_issue_id: number }) => {
      if (route !== "POST /repos/{owner}/{repo}/issues/{issue_number}/sub_issues") throw new Error(`unexpected ${route}`);
      const child = issues.find((i) => i.id === p.sub_issue_id)!;
      const list = (subIssues[p.issue_number] ??= []);
      if (list.includes(child.number)) throw Object.assign(new Error("already a sub-issue"), { status: 422 });
      list.push(child.number);
      return { data: {} };
    },
    paginate: async (fn: unknown, p: Record<string, unknown>) => {
      if (fn === "GET /repos/{owner}/{repo}/issues/{issue_number}/sub_issues") {
        return (subIssues[p.issue_number as number] ?? []).map((n) => find(n));
      }
      return (await (fn as (p: unknown) => Promise<{ data: unknown[] }>)(p)).data;
    },
  };
  return { octokit: octokit as unknown as Octokit, issues, comments, subIssues, createParams, files, contentRequests, pulls, reviewRequests, reviews };
}

trackerConformance("github (fake REST client)", () => {
  const { octokit } = fakeGitHub();
  return { tracker: new GitHubProvider({ owner: "o", repo: "r", octokit }), assignee: { login: "someone" } };
});

describe("GitHubProvider specifics", () => {
  const make = () => {
    const fake = fakeGitHub();
    return { ...fake, gh: new GitHubProvider({ owner: "o", repo: "r", octokit: fake.octokit }) };
  };
  const draft = { type: "feature" as const, title: "T", summary: "S", acceptanceCriteria: [{ id: "AC-1", text: "Given…" }] };

  it("never sets labels or assignees on create (GitHub applies those asynchronously)", async () => {
    const { gh, createParams } = make();
    const ref = await gh.create(draft, { state: "ready", owner: { login: "bob" } });
    expect(createParams).toEqual([{ ...createParams[0], labels: undefined, assignees: undefined }]);
    await gh.setState(ref, "development");
    await new Promise((r) => setTimeout(r, 5)); // let any background job run
    const states = (await gh.history(ref)).flatMap((e) => (e.kind === "state-changed" ? [e.to] : []));
    expect(states).toEqual(["ready", "development"]);
    expect((await gh.get(ref)).owner).toEqual({ login: "bob" });
  });

  it("parses references in all the forms people paste, for this repo only", () => {
    const { gh } = make();
    for (const t of ["42", "#42", "o/r#42", "O/R#42", "https://github.com/o/r/issues/42"]) expect(gh.parseRef(t)?.id).toBe("42");
    expect(gh.parseRef("other/r#42")).toBeNull();
    expect(gh.parseRef("https://github.com/o/r/pull/42")).toBeNull();
  });

  it("closes the issue on released/cancelled, and reopens it when work goes back", async () => {
    const { gh, issues } = make();
    const ref = await gh.create(draft, { state: "uat", owner: null });
    await gh.setState(ref, "released");
    expect(issues[0]).toMatchObject({ state: "closed", state_reason: "completed" });
    // e.g. a merged PR closed it while it was in testing; a rejection reopens it
    await gh.setState(ref, "intake");
    expect(issues[0]?.state).toBe("open");
    const other = await gh.create(draft, { state: "intake", owner: null });
    await gh.setState(other, "cancelled");
    expect(issues[1]).toMatchObject({ state: "closed", state_reason: "not_planned" });
  });

  it("changes the type label on update, keeping the others", async () => {
    const { gh } = make();
    const ref = await gh.create(draft, { state: "intake", owner: null });
    await gh.update(ref, { type: "bug" });
    const item = await gh.get(ref);
    expect([item.type, item.state, item.priority]).toEqual(["bug", "intake", "normal"]);
  });

  it("leaves a closed issue closed while it is in testing or UAT", async () => {
    const { gh, issues } = make();
    const ref = await gh.create(draft, { state: "review", owner: null });
    issues[0]!.state = "closed"; // the PR's "Closes #1" closed it on merge
    await gh.setState(ref, "testing");
    expect(issues[0]?.state).toBe("closed");
  });

  it("mirrors parent links to sub-issues, idempotently", async () => {
    const { gh, subIssues } = make();
    const parent = await gh.create({ ...draft, type: "initiative" }, { state: "intake", owner: null });
    const child = await gh.create(draft, { state: "intake", owner: null });
    await gh.link(child, "parent", parent);
    await gh.link(child, "parent", parent);
    expect(subIssues[1]).toEqual([2]);
  });

  it("reads files from the default branch, null when absent", async () => {
    const fake = fakeGitHub();
    const gh = new GitHubProvider({ owner: "o", repo: "r", octokit: fake.octokit, defaultBranch: "trunk" });
    fake.files["docs/sdlc/a/initiative-summary.md"] = "## Overview\n\nHello ✓\n";
    expect(await gh.readFile("./docs/sdlc/a/initiative-summary.md")).toBe("## Overview\n\nHello ✓\n");
    expect(fake.contentRequests[0]).toEqual(expect.objectContaining({ path: "docs/sdlc/a/initiative-summary.md", ref: "trunk" }));
    expect(await gh.readFile("docs/missing.md")).toBeNull();
    // a pull request's own files, from its branch
    await gh.readFile("docs/sdlc/a/initiative-summary.md", "feature/issue-1-a");
    expect(fake.contentRequests.at(-1)).toEqual(expect.objectContaining({ ref: "feature/issue-1-a" }));
  });

  it("submits reviews with the backend's verdicts", async () => {
    const fake = fakeGitHub();
    const gh = new GitHubProvider({ owner: "o", repo: "r", octokit: fake.octokit });
    const pr = { backend: "github" as const, id: "7", display: "#7" };
    await gh.submitReview(pr, { verdict: "approve", body: "AC-1 is tested." });
    await gh.submitReview(pr, { verdict: "request-changes", body: "Missing the report." });
    await gh.submitReview(pr, { verdict: "comment", body: "A note." });
    expect(fake.reviews.map((r) => [r.pull_number, r.event])).toEqual([
      [7, "APPROVE"],
      [7, "REQUEST_CHANGES"],
      [7, "COMMENT"],
    ]);
  });

  it("requests reviewers on a new pull request, skipping the author and tolerating non-collaborators", async () => {
    const { gh, pulls, reviewRequests } = make();
    const pr = await gh.openPullRequest({ branch: "docs/a", title: "Summary", body: "Please review.", closes: [], reviewers: ["@alice", "octo-user"] });
    expect(pr.display).toBe("#101");
    expect(pulls[0]).toMatchObject({ head: "docs/a", base: "main" });
    expect(reviewRequests).toEqual([expect.objectContaining({ pull_number: 101, reviewers: ["alice"] })]);
    await expect(gh.openPullRequest({ branch: "docs/b", title: "T", body: "B", closes: [], reviewers: ["outsider"] })).resolves.toMatchObject({ display: "#102" });
  });

  it("keeps labels people added by hand when changing state", async () => {
    const { gh, issues } = make();
    const ref = await gh.create(draft, { state: "intake", owner: null });
    issues[0]!.labels.push({ name: "accessibility" });
    await gh.setState(ref, "ready");
    expect(issues[0]!.labels.map((l) => l.name).sort()).toEqual(["accessibility", "priority:normal", "state:ready", "type:feature"]);
  });
});

describe("GitHubProvider: pull requests for a work item", () => {
  interface FakePull { number: number; body: string; state: "open" | "closed"; merged_at?: string; author: string }

  /** Pull requests and issue timelines only; counts the listings so caching shows. */
  function fakePulls(pullList: FakePull[], crossRefs: Record<number, number[]>) {
    const calls = { list: 0 };
    const octokit = {
      issues: {
        listEventsForTimeline: async (p: { issue_number: number }) => ({
          data: (crossRefs[p.issue_number] ?? []).map((n) => ({ event: "cross-referenced", source: { issue: { number: n, pull_request: {}, repository: { full_name: "o/r" } } } })),
        }),
      },
      pulls: {
        list: async (p: { state: "open" | "closed" }) => {
          calls.list++;
          return { data: pullList.filter((x) => x.state === p.state).map(({ number, body }) => ({ number, body })) };
        },
        get: async (p: { pull_number: number }) => {
          const x = pullList.find((y) => y.number === p.pull_number)!;
          return {
            data: {
              number: x.number, title: `PR ${x.number}`, html_url: `https://github.com/o/r/pull/${x.number}`, state: x.state,
              merged_at: x.merged_at ?? null, user: { login: x.author }, head: { ref: `b${x.number}` }, base: { ref: "main" }, body: x.body,
            },
          };
        },
        listReviews: async () => ({ data: [] }),
      },
      paginate: async (fn: (p: unknown) => Promise<{ data: unknown[] }>, p: unknown) => (await fn(p)).data,
    };
    return { gh: new GitHubProvider({ owner: "o", repo: "r", octokit: octokit as unknown as Octokit }), calls };
  }
  const item = (n: number) => ({ backend: "github" as const, id: String(n), display: `#${n}` });

  it("finds a pull request GitHub did not link, from the closing reference in its body", async () => {
    // #10: a person opened it, so GitHub linked it. #11 and #12: written with the Actions token, unlinked.
    const { gh } = fakePulls(
      [
        { number: 10, body: "Closes #1", state: "open", author: "alice" },
        { number: 11, body: "Closes #2\n\nAdds a README.", state: "open", author: "github-actions[bot]" },
        { number: 12, body: "Fixes #3", state: "closed", merged_at: "2026-01-02T00:00:00Z", author: "github-actions[bot]" },
        { number: 13, body: "Mentions #2 but closes nothing.", state: "open", author: "bob" },
        { number: 14, body: "Closes other/repo#2", state: "open", author: "bob" },
      ],
      { 1: [10] },
    );
    expect((await gh.pullRequestsFor(item(1))).map((p) => p.ref.display)).toEqual(["#10"]);
    expect((await gh.pullRequestsFor(item(2))).map((p) => [p.ref.display, p.state, p.author?.login])).toEqual([["#11", "open", "github-actions[bot]"]]);
    expect((await gh.pullRequestsFor(item(3))).map((p) => [p.ref.display, p.state])).toEqual([["#12", "merged"]]);
    expect(await gh.pullRequestsFor(item(4))).toEqual([]);
  });

  it("lists the repository's pull requests once for many lookups", async () => {
    const { gh, calls } = fakePulls([{ number: 10, body: "Closes #1", state: "open", author: "alice" }], { 1: [10] });
    for (const n of [1, 2, 3, 1]) await gh.pullRequestsFor(item(n));
    expect(calls.list).toBe(2); // one open listing and one closed, shared by the four lookups
    expect((await gh.pullRequestsFor(item(1))).map((p) => p.ref.display)).toEqual(["#10"]); // linked and in the body: once
  });
});

describe("GitHubProvider: a code repository whose work items are in another repository (ADR-014)", () => {
  /** o/api's pull requests, and o/shop's issue timelines; records which repository each call named. */
  function fakeCodeRepo(pulls: { number: number; body: string }[], crossRefs: Record<number, { number: number; repo: string }[]>) {
    const calls: { call: string; repo: string }[] = [];
    const created: { body: string }[] = [];
    const octokit = {
      issues: {
        listEventsForTimeline: async (p: { owner: string; repo: string; issue_number: number }) => {
          calls.push({ call: "timeline", repo: `${p.owner}/${p.repo}` });
          return {
            data: (crossRefs[p.issue_number] ?? []).map((x) => ({ event: "cross-referenced", source: { issue: { number: x.number, pull_request: {}, repository: { full_name: x.repo } } } })),
          };
        },
      },
      pulls: {
        list: async (p: { owner: string; repo: string; state: string }) => {
          calls.push({ call: "list", repo: `${p.owner}/${p.repo}` });
          return { data: p.state === "open" ? pulls : [] };
        },
        get: async (p: { owner: string; repo: string; pull_number: number }) => {
          calls.push({ call: "get", repo: `${p.owner}/${p.repo}` });
          const x = pulls.find((y) => y.number === p.pull_number)!;
          return {
            data: {
              number: x.number, title: "T", html_url: `https://github.com/o/api/pull/${x.number}`, state: "open", merged_at: null,
              user: { login: "bob" }, head: { ref: "b" }, base: { ref: "main" }, body: x.body,
            },
          };
        },
        listReviews: async () => ({ data: [] }),
        create: async (p: { body: string }) => {
          created.push(p);
          return { data: { number: 30, html_url: "https://github.com/o/api/pull/30", user: { login: "bob" } } };
        },
      },
      paginate: async (fn: (p: unknown) => Promise<{ data: unknown[] }>, p: unknown) => (await fn(p)).data,
    };
    const gh = new GitHubProvider({ owner: "o", repo: "api", tracker: { owner: "o", repo: "shop" }, octokit: octokit as unknown as Octokit });
    return { gh, calls, created };
  }
  const item = (n: number) => ({ backend: "github" as const, id: String(n), display: `#${n}` });

  it("names the items by their repository, and shows its pull requests with its own", async () => {
    const { gh, created } = fakeCodeRepo([{ number: 7, body: "Closes o/shop#5\n\nCloses #6 (this repository's issue, not a work item)" }], {});
    expect(gh.closingReference(item(5))).toBe("Closes o/shop#5");
    const ref = await gh.openPullRequest({ branch: "feature/issue-5-x", title: "#5: export", body: "The export.", closes: [item(5)] });
    expect(ref.display).toBe("o/api#30");
    expect(created[0]!.body).toBe("The export.\n\nCloses o/shop#5\n");
    const pr = await gh.pullRequest({ backend: "github", id: "7", display: "o/api#7" });
    expect(pr.ref.display).toBe("o/api#7");
    expect(pr.workItems.map((w) => w.display)).toEqual(["#5"]);
  });

  it("finds an item's pull requests in this repository from the item's own timeline", async () => {
    const { gh, calls } = fakeCodeRepo(
      [
        { number: 7, body: "A person opened it: GitHub linked it." },
        { number: 8, body: "Closes o/shop#5" },
      ],
      { 5: [{ number: 7, repo: "o/api" }, { number: 3, repo: "o/shop" }] },
    );
    expect((await gh.pullRequestsFor(item(5))).map((p) => p.ref.display)).toEqual(["o/api#7", "o/api#8"]);
    expect(calls.find((c) => c.call === "timeline")).toEqual({ call: "timeline", repo: "o/shop" });
    expect(calls.filter((c) => c.call !== "timeline").every((c) => c.repo === "o/api")).toBe(true);
  });
});

describe("GitHubProvider: deployments", () => {
  it("says which permission is missing when the token cannot read deployments", async () => {
    const octokit = {
      repos: {
        listDeployments: async () => {
          throw Object.assign(new Error("Resource not accessible by integration"), { status: 403 });
        },
      },
    };
    const gh = new GitHubProvider({ owner: "o", repo: "r", octokit: octokit as unknown as Octokit });
    await expect(gh.deployments({ environment: "staging" })).rejects.toThrow(/Cannot read o\/r's deployments.*`deployments: read` under `permissions:`.*kw adopt --force/);
  });
});

describe("GitHubProvider: release notes", () => {
  const fake = (existing: { id: number; body: string | null } | null) => {
    const calls: { kind: string; p: Record<string, unknown> }[] = [];
    const octokit = {
      repos: {
        getReleaseByTag: async (p: { tag: string }) => {
          calls.push({ kind: "get", p });
          if (!existing) throw Object.assign(new Error("Not Found"), { status: 404 });
          return { data: { ...existing, html_url: `https://github.com/o/r/releases/tag/${p.tag}` } };
        },
        updateRelease: async (p: Record<string, unknown>) => (calls.push({ kind: "update", p }), { data: {} }),
        createRelease: async (p: Record<string, unknown>) => (calls.push({ kind: "create", p }), { data: { html_url: `https://github.com/o/r/releases/tag/${String(p.tag_name)}` } }),
      },
    };
    return { calls, gh: new GitHubProvider({ owner: "o", repo: "r", octokit: octokit as unknown as Octokit }) };
  };

  it("creates the tag's release when there is none", async () => {
    const { gh, calls } = fake(null);
    expect(await gh.publishReleaseNotes("v1.0.0", "## v1.0.0")).toBe("https://github.com/o/r/releases/tag/v1.0.0");
    expect(calls.at(-1)).toMatchObject({ kind: "create", p: { tag_name: "v1.0.0", name: "v1.0.0", body: expect.stringContaining("## v1.0.0") } });
  });

  it("adds the notes to an existing release, keeping its text, and leaves it alone when unchanged", async () => {
    const { gh, calls } = fake({ id: 7, body: "Highlights." });
    await gh.publishReleaseNotes("v1.0.0", "## v1.0.0");
    const update = calls.find((c) => c.kind === "update")!;
    expect(update.p).toMatchObject({ release_id: 7, body: expect.stringMatching(/^Highlights\.\n\n<!-- kworum:release-notes -->\n## v1\.0\.0/) });

    const same = fake({ id: 7, body: update.p.body as string });
    await same.gh.publishReleaseNotes("v1.0.0", "## v1.0.0");
    expect(same.calls.map((c) => c.kind)).toEqual(["get"]);
  });
});
