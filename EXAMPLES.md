# SysML v2 MCP Server — Example Prompts

Two natural-language prompts for each of the 38 tools. Use these directly in Claude Desktop or any MCP-compatible AI assistant.

> **Note:** Replace placeholder values like `<project_id>`, `<commit_id>`, `<branch_id>` etc. with real UUIDs from your SysML v2 server. You can ask Claude to look them up first (e.g. *"List my projects"*) before using them in follow-up prompts.

---

## Project Services

### `sysmlv2_get_projects` — List all projects
- *"List all my SysML v2 projects."*
- *"What projects are available on the server?"*

### `sysmlv2_get_project` — Get project by ID
- *"Get the details of project `<project_id>`."*
- *"Show me the name and description of project `<project_id>`."*

### `sysmlv2_create_project` — Create new project
- *"Create a new SysML v2 project called 'Lunar Rover Mission'."*
- *"Create a project named 'EV Powertrain System' with description 'Electric vehicle powertrain model'."*

### `sysmlv2_update_project` — Update project name / description
- *"Rename project `<project_id>` to 'Lunar Rover Mission v2'."*
- *"Update the description of project `<project_id>` to 'Updated requirements baseline for Q3'."*

### `sysmlv2_delete_project` — Delete project
- *"Delete project `<project_id>`. I understand this is irreversible."*
- *"Remove the project `<project_id>` from the server."*

---

## Commit Services

### `sysmlv2_get_commits` — List commits for a project
- *"List all commits for project `<project_id>`."*
- *"Show me the commit history of project `<project_id>`."*

### `sysmlv2_get_commit` — Get commit by ID
- *"Get the details of commit `<commit_id>` in project `<project_id>`."*
- *"What was committed in commit `<commit_id>`?"*

### `sysmlv2_create_commit` — Create new commit
- *"Create a new commit on branch `<branch_id>` in project `<project_id>` with description 'Initial model baseline'."*
- *"Commit the pending changes to project `<project_id>` with message 'Added propulsion subsystem'."*

### `sysmlv2_diff_commits` — Diff two commits
- *"Show me the differences between commit `<commit_id_a>` and commit `<commit_id_b>` in project `<project_id>`."*
- *"What elements were added or deleted between commit `<old_commit>` and commit `<new_commit>`?"*

### `sysmlv2_get_commit_changes` — Get change set for a commit
- *"What changes were made in commit `<commit_id>` of project `<project_id>`?"*
- *"List all elements that were updated in commit `<commit_id>`."*

### `sysmlv2_get_commit_change` — Get a specific change by ID
- *"Show me the details of change `<change_id>` in commit `<commit_id>` of project `<project_id>`."*
- *"What exactly changed in change record `<change_id>`?"*

---

## Branch Services

### `sysmlv2_get_branches` — List branches
- *"List all branches in project `<project_id>`."*
- *"What branches exist for project `<project_id>`?"*

### `sysmlv2_get_branch` — Get branch by ID
- *"Get the details of branch `<branch_id>` in project `<project_id>`."*
- *"What is the head commit of branch `<branch_id>`?"*

### `sysmlv2_create_branch` — Create new branch
- *"Create a new branch called 'feature/propulsion-update' in project `<project_id>`."*
- *"Create a branch named 'review/baseline-q3' in project `<project_id>` with description 'Q3 design review branch'."*

### `sysmlv2_delete_branch` — Delete branch
- *"Delete branch `<branch_id>` from project `<project_id>`."*
- *"Remove the 'feature/old-experiment' branch from project `<project_id>`."*

### `sysmlv2_merge_branch` — Merge source commit into target branch
- *"Merge commit `<source_commit_id>` into branch `<target_branch_id>` of project `<project_id>`."*
- *"Merge the latest changes from commit `<source_commit_id>` into the main branch `<target_branch_id>`."*

---

## Tag Services

### `sysmlv2_get_tags` — List tags
- *"List all tags in project `<project_id>`."*
- *"What tagged baselines exist for project `<project_id>`?"*

### `sysmlv2_get_tag` — Get tag by ID
- *"Show me the details of tag `<tag_id>` in project `<project_id>`."*
- *"Which commit does tag `<tag_id>` point to?"*

### `sysmlv2_create_tag` — Create tag on a commit
- *"Tag commit `<commit_id>` in project `<project_id>` as 'PDR-Baseline'."*
- *"Create a tag called 'CDR-2024' pointing to commit `<commit_id>` in project `<project_id>`."*

### `sysmlv2_delete_tag` — Delete tag
- *"Delete tag `<tag_id>` from project `<project_id>`."*
- *"Remove the 'old-baseline' tag from project `<project_id>`."*

---

## Element Navigation

### `sysmlv2_get_elements` — Get all elements (paginated)
- *"Get all elements from commit `<commit_id>` in project `<project_id>`."*
- *"Retrieve the first 200 elements from commit `<commit_id>` in project `<project_id>`."*

### `sysmlv2_get_element` — Get element by ID
- *"Show me the details of element `<element_id>` in commit `<commit_id>` of project `<project_id>`."*
- *"What is the type and name of element `<element_id>`?"*

### `sysmlv2_get_roots` — Get root elements
- *"What are the root elements in commit `<commit_id>` of project `<project_id>`?"*
- *"Show me the top-level model structure in commit `<commit_id>`."*

### `sysmlv2_get_element_relationships` — Get element relationships
- *"What relationships does element `<element_id>` have in commit `<commit_id>`?"*
- *"Show me all outgoing relationships from element `<element_id>` in commit `<commit_id>` of project `<project_id>`."*

---

## Query Services

### `sysmlv2_get_queries` — List saved queries
- *"List all saved queries in project `<project_id>`."*
- *"What queries have been saved for project `<project_id>`?"*

### `sysmlv2_get_query` — Get query by ID
- *"Show me the definition of query `<query_id>` in project `<project_id>`."*
- *"What does saved query `<query_id>` filter for?"*

### `sysmlv2_create_query` — Create saved query
- *"Create a saved query in project `<project_id>` that returns all PartUsage elements."*
- *"Save a query named 'All Interfaces' in project `<project_id>` that finds all InterfaceUsage elements."*

### `sysmlv2_update_query` — Update saved query
- *"Update query `<query_id>` in project `<project_id>` to also select the 'description' field."*
- *"Rename saved query `<query_id>` to 'All PartUsage Elements - Updated'."*

### `sysmlv2_delete_query` — Delete saved query
- *"Delete saved query `<query_id>` from project `<project_id>`."*
- *"Remove the query `<query_id>` — it's no longer needed."*

### `sysmlv2_execute_query` — Execute ad-hoc query
- *"Find all PartUsage elements in commit `<commit_id>` of project `<project_id>`."*
- *"Query project `<project_id>` at commit `<commit_id>` for all elements where @type equals 'AttributeUsage', returning name and qualifiedName."*

### `sysmlv2_execute_query_by_id` — Execute saved query by ID
- *"Run saved query `<query_id>` on project `<project_id>`."*
- *"Execute saved query `<query_id>` scoped to commit `<commit_id>` in project `<project_id>`."*

---

## Evaluation Services *(Teamwork Cloud only)*

### `sysmlv2_evaluate` — Evaluate parametric model (project level)
- *"Evaluate the parametric model in project `<project_id>` with context 'MassRollup::spacecraft', setting propulsion.mass to 120."*
- *"Run the parametric evaluation for project `<project_id>` with context 'PowerBudget::system' and return all output values."*

### `sysmlv2_evaluate_commit` — Evaluate parametric model at a specific commit
- *"Evaluate the parametric model at commit `<commit_id>` in project `<project_id>` with context 'ThermalModel::satellite'."*
- *"Run parametric evaluation at commit `<commit_id>` with inputs: panel.area=10.5, and return the power output."*

### `sysmlv2_export_evaluation_table` — Export evaluation table (project level)
- *"Export the evaluation results table for project `<project_id>` as a structured table."*
- *"Show me the evaluation table for project `<project_id>` filtered to show only FAIL verification results."*

### `sysmlv2_evaluate_commit_table` — Export evaluation table at a specific commit
- *"Export the evaluation results table for commit `<commit_id>` in project `<project_id>`."*
- *"Show the parametric evaluation table at commit `<commit_id>` with verification filter set to ALL."*

---

## Convenience Tools

### `sysmlv2_get_requirements` — Get all requirements
- *"List all requirements in commit `<commit_id>` of project `<project_id>`."*
- *"Show me all RequirementUsage elements with their reqId and text from commit `<commit_id>`."*

### `sysmlv2_get_views` — Get all views *(Teamwork Cloud only)*
- *"List all views and diagrams in commit `<commit_id>` of project `<project_id>` with their MagicLab links."*
- *"Show me all ViewUsage elements in commit `<commit_id>` so I can open them in MagicLab."*

### `sysmlv2_open_magiclab` — Generate MagicLab URL *(Teamwork Cloud only)*
- *"Give me the MagicLab URL for project `<project_id>`."*
- *"Generate a direct link to element `<element_id>` in project `<project_id>` in the MagicLab web UI."*

---

## Chained Prompt Examples

These multi-step examples show how Claude can chain tools together in a single conversation.

**Explore a project from scratch:**
> *"List my projects, then show me the branches and latest commit of the first one, and list the root elements."*

**Requirements traceability:**
> *"Get all requirements from the latest commit of project `<project_id>` and summarise them in a table with reqId, name, and text."*

**Model diff review:**
> *"Compare the last two commits of project `<project_id>` and tell me what elements were added, updated, or deleted."*

**Parametric design check:**
> *"Evaluate the mass rollup for project `<project_id>` with context 'MassRollup::spacecraft', then export the evaluation table filtered to FAIL results only."*

**Branch and tag workflow:**
> *"Create a new branch called 'review/pdr' in project `<project_id>`, then tag the current head commit as 'PDR-Baseline'."*
