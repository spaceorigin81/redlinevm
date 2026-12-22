# RedlineVM MCP Server Setup

`redline_engine/mcp_server.py` exposes 5 local-first MCP tools over stdio:

- `reconstruct_redline(file_path, max_pages?)` — PyMuPDF vector-intersection PDF & OOXML `.docx` Track Changes reconstructor
- `trace_stealth_blast_radius(text, edited_term, base_clause?, amended_clause?, max_hops?)` — NetworkX multi-hop call graph + legal shift score
- `prove_scenario_z3(ir_dict?, scenario?)` — `z3-solver` SAT/UNSAT + minimal `unsat_core()` + `z3.Optimize()` counterfactual repair
- `find_contract_contradictions(ir_dict?)` — zero-prompt drafting-bug scanner
- `tombstone_blackboard(register_entries?, mutated_ids?)` — surgical tombstoning & cascading `STALE` memory manager

## Verify Locally

```powershell
cd D:\redlinevm\services\engine
.venv\Scripts\python.exe -c "from redline_engine.mcp_server import create_fastmcp_server; s = create_fastmcp_server(); print('FastMCP ready:', s.name)"
```

## Claude Desktop (`%APPDATA%\Claude\claude_desktop_config.json`)

```json
{
  "mcpServers": {
    "redlinevm": {
      "command": "D:\\redlinevm\\services\\engine\\.venv\\Scripts\\python.exe",
      "args": ["-m", "redline_engine.mcp_server"],
      "cwd": "D:\\redlinevm\\services\\engine"
    }
  }
}
```

## Cursor (`.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "redlinevm": {
      "command": "D:\\redlinevm\\services\\engine\\.venv\\Scripts\\python.exe",
      "args": ["-m", "redline_engine.mcp_server"],
      "cwd": "D:\\redlinevm\\services\\engine"
    }
  }
}
```

*(Uses the same `redline_engine.mcp_server` module path as Claude Desktop above.)*
