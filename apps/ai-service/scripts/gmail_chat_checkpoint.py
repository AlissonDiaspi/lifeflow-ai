"""Inspect tool execution metadata only; never prints email bodies or credentials."""
import asyncio
import json
import selectors
import sys
import tempfile
from pathlib import Path
from datetime import datetime,timezone
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from app.agents.checkpointer import checkpoint_manager
from app.agents.graph import build_agent_graph
from app.services.agent_service import AgentService

async def main():
    state=json.loads((Path(tempfile.gettempdir())/"lifeflow-phase3-homologation-state.json").read_text(encoding="utf-8"))
    async with checkpoint_manager() as checkpointer:
        graph=build_agent_graph(checkpointer)
        snapshot=await graph.aget_state(AgentService._config(state["conversationId"]))
        results=snapshot.values.get("tool_results",[])
        result={"step":"chat_checkpoint","status":"PASSED" if any(r.get("name")=="gmail_read" and r.get("status")=="success" for r in results) else "INCOMPLETE",
            "timestamp":datetime.now(timezone.utc).isoformat(),"checkpointPresent":bool(snapshot.values),
            "nextNodes":list(snapshot.next),"tools":[{"name":r.get("name"),"status":r.get("status")} for r in results],
            "gmailReadSucceeded":any(r.get("name")=="gmail_read" and r.get("status")=="success" for r in results)}
        report_path=Path(__file__).resolve().parents[3]/"ml/evaluation/phase3_real_homologation.json"
        report=json.loads(report_path.read_text(encoding="utf-8"))
        report["checks"].append(result)
        report_path.write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding="utf-8")
        print(json.dumps(result))
if __name__=="__main__":
    factory=(lambda:asyncio.SelectorEventLoop(selectors.SelectSelector())) if sys.platform=="win32" else asyncio.new_event_loop
    with asyncio.Runner(loop_factory=factory) as runner:runner.run(main())

