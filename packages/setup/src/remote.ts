/** Recognise where a repository is hosted from its git remote URL. */
export type Remote =
  | { backend: "github"; owner: string; repo: string; url: string }
  | { backend: "azure-devops"; organization: string; project: string; repo: string; url: string }
  | { backend: "unknown"; url: string };

export function parseRemote(url: string): Remote {
  const u = url.trim();
  let m =
    /^(?:https?:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([^/]+)\/([^/]+?)(?:\.git)?\/?$/i.exec(u);
  if (m) return { backend: "github", owner: m[1]!, repo: m[2]!, url: u };

  m = /^https?:\/\/(?:[^@/]+@)?dev\.azure\.com\/([^/]+)\/([^/]+)\/_git\/([^/]+?)\/?$/i.exec(u);
  if (m) return ado(m[1]!, m[2]!, m[3]!, u);
  m = /^(?:ssh:\/\/)?git@ssh\.dev\.azure\.com:(?:v3\/)?([^/]+)\/([^/]+)\/([^/]+?)\/?$/i.exec(u);
  if (m) return ado(m[1]!, m[2]!, m[3]!, u);
  m = /^https?:\/\/(?:[^@/]+@)?([^./]+)\.visualstudio\.com\/(?:DefaultCollection\/)?([^/]+)\/_git\/([^/]+?)\/?$/i.exec(u);
  if (m) return ado(m[1]!, m[2]!, m[3]!, u);

  return { backend: "unknown", url: u };
}

const ado = (organization: string, project: string, repo: string, url: string): Remote => ({
  backend: "azure-devops",
  organization: decodeURIComponent(organization),
  project: decodeURIComponent(project),
  repo: decodeURIComponent(repo),
  url,
});
