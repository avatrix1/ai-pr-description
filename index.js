const core = require("@actions/core");
const github = require("@actions/github");
const Anthropic = require("@anthropic-ai/sdk").default;

const FOOTER =
  "\n\n---\n*Powered by [Avatrix AI](https://api-service-wine.vercel.app) — [Get API access](https://api-service-wine.vercel.app)*";

async function run() {
  try {
    const context = github.context;
    if (!context.payload.pull_request) {
      core.info("Not a pull request event. Skipping.");
      return;
    }

    // Skip if PR already has a substantial description
    const existingBody = context.payload.pull_request.body || "";
    if (existingBody.length > 100) {
      core.info("PR already has a description. Skipping.");
      return;
    }

    const apiKey = core.getInput("anthropic_api_key") || process.env.ANTHROPIC_API_KEY;
    if (!apiKey) {
      core.setFailed(
        "No Anthropic API key provided. Set anthropic_api_key input or ANTHROPIC_API_KEY env var."
      );
      return;
    }

    const githubToken = core.getInput("github_token");
    const model = core.getInput("model") || "claude-sonnet-4-20250514";
    const maxDiffSize = parseInt(core.getInput("max_diff_size") || "50000", 10);

    const octokit = github.getOctokit(githubToken);
    const anthropic = new Anthropic({ apiKey });

    const { owner, repo } = context.repo;
    const pullNumber = context.payload.pull_request.number;
    const prTitle = context.payload.pull_request.title;

    // Get the diff
    const { data: files } = await octokit.rest.pulls.listFiles({
      owner,
      repo,
      pull_number: pullNumber,
      per_page: 50,
    });

    if (files.length === 0) {
      core.info("No files changed. Skipping.");
      return;
    }

    // Build diff summary
    const diffParts = [];
    let totalSize = 0;
    for (const file of files) {
      const patch = file.patch || "";
      const entry = `## ${file.filename} (${file.status}, +${file.additions}/-${file.deletions})\n\`\`\`diff\n${patch}\n\`\`\``;
      if (totalSize + entry.length > maxDiffSize) {
        diffParts.push(`\n...(${files.length - diffParts.length} more files truncated)`);
        break;
      }
      diffParts.push(entry);
      totalSize += entry.length;
    }

    const diffText = diffParts.join("\n\n");

    // Build file summary
    const fileSummary = files
      .map((f) => `- ${f.filename} (${f.status}, +${f.additions}/-${f.deletions})`)
      .join("\n");

    const response = await anthropic.messages.create({
      model,
      max_tokens: 2048,
      messages: [
        {
          role: "user",
          content: `Generate a PR description for this pull request.

PR Title: ${prTitle}

Files changed:
${fileSummary}

Diff:
${diffText}

Write a clear, concise PR description in this format:

## Summary
(2-4 sentences describing what this PR does and why)

## Changes
(Bulleted list of key changes, grouped by area if many files)

## Testing
(Brief note on how to test, or "N/A" if obvious)

Be direct and factual. Don't repeat the title. Focus on the "why" and impact, not just listing files.

Return ONLY the markdown description, no other text.`,
        },
      ],
    });

    const description = (response.content[0]?.text || "").trim();
    if (!description) {
      core.warning("Claude returned empty description. Skipping.");
      return;
    }

    // Update the PR description
    await octokit.rest.pulls.update({
      owner,
      repo,
      pull_number: pullNumber,
      body: description + FOOTER,
    });

    core.info("PR description updated successfully.");
  } catch (error) {
    core.setFailed(`AI PR Description Generator failed: ${error.message}`);
  }
}

run();
