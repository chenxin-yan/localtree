import { getCommitsThatAddFiles } from "@changesets/git";
import { Schema } from "effect";

const Query = `
  query Changeset($oid: GitObjectID!) {
    repository(owner: "gerardsoftware", name: "localtree") {
      object(oid: $oid) {
        ... on Commit {
          associatedPullRequests(first: 10) {
            nodes { number merged author { kind: __typename login } }
          }
          authors(first: 100) { nodes { user { login } } }
        }
      }
    }
  }
`;

const CommitSchema = Schema.Struct({
  associatedPullRequests: Schema.NullOr(
    Schema.Struct({
      nodes: Schema.Array(
        Schema.Struct({
          number: Schema.Number,
          merged: Schema.Boolean,
          author: Schema.NullOr(Schema.Struct({ kind: Schema.String, login: Schema.String })),
        }),
      ),
    }),
  ),
  authors: Schema.Struct({
    nodes: Schema.Array(
      Schema.Struct({ user: Schema.NullOr(Schema.Struct({ login: Schema.String })) }),
    ),
  }),
});

const decodeResponse = Schema.decodeUnknownSync(
  Schema.Struct({
    data: Schema.Struct({ repository: Schema.Struct({ object: CommitSchema }) }),
    errors: Schema.optional(Schema.Array(Schema.Unknown)),
  }),
);

export interface Attribution {
  pr?: number;
  contributors: Array<string>;
}

export function attribution(commit: typeof CommitSchema.Type): Attribution {
  const pr = commit.associatedPullRequests?.nodes.find((pull) => pull.merged);
  // GitHub lists the Git author first, then recognized Co-authored-by trailers.
  const [author, ...coauthors] = commit.authors.nodes;
  const primary = pr?.author ?? author?.user;
  const contributors = [primary, ...coauthors.map((actor) => actor.user)].flatMap((user) => {
    if (!user || ("kind" in user && user.kind === "Bot") || user.login.endsWith("[bot]")) {
      return [];
    }
    return [user.login];
  });
  return { pr: pr?.number, contributors };
}

export async function getAttributions(files: Array<string>) {
  const token = process.env.GITHUB_TOKEN;
  if (!token) {
    if (process.env.GITHUB_ACTIONS) {
      throw new Error("Set GITHUB_TOKEN to the release app token.");
    }
    process.stderr.write(
      "No GITHUB_TOKEN. Skipping GitHub links and credits for this local version.\n",
    );
    return [];
  }

  const commits = await getCommitsThatAddFiles(files, { cwd: process.cwd() });
  const credits = new Map<string, Attribution>();
  for (const oid of new Set(commits)) {
    if (!oid) {
      throw new Error("Commit pending changesets before looking up GitHub credits.");
    }
    const response = await fetch("https://api.github.com/graphql", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query: Query, variables: { oid } }),
    });
    if (!response.ok) {
      throw new Error(`GitHub lookup failed for ${oid} (HTTP ${response.status}).`);
    }
    const { data, errors } = decodeResponse(await response.json());
    if (errors?.length) {
      throw new Error(`GitHub returned incomplete attribution for ${oid}.`);
    }
    credits.set(oid, attribution(data.repository.object));
  }
  return commits.map((oid) => (oid ? credits.get(oid) : undefined));
}
