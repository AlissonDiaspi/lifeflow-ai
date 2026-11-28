"""Read tool metadata only for a known evaluation conversation."""
import asyncio
import json
import selectors
import sys
from pathlib import Path
from uuid import UUID
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from app.agents.checkpointer import checkpoint_manager
from app.agents.graph import build_agent_graph
from app.services.agent_service import AgentService

async def main():
    thread=str(UUID(sys.argv[1]))
    async with checkpoint_manager() as checkpointer:
        graph=build_agent_graph(checkpointer)
        snapshot=await graph.aget_state(AgentService._config(thread))
        results=snapshot.values.get('tool_results',[])
        print(json.dumps({'checkpointPresent':bool(snapshot.values),'nextNodes':list(snapshot.next),'tools':[{'name':r.get('name'),'status':r.get('status')} for r in results]}))

if __name__=='__main__':
    factory=(lambda:asyncio.SelectorEventLoop(selectors.SelectSelector())) if sys.platform=='win32' else asyncio.new_event_loop
    with asyncio.Runner(loop_factory=factory) as runner:runner.run(main())
