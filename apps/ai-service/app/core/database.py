"""Bounded pools, created lazily within an event loop and closed at shutdown."""
import asyncio
from psycopg.conninfo import make_conninfo, conninfo_to_dict
from psycopg_pool import AsyncConnectionPool
from app.core.config import settings

pools={}
locks={}


async def pool_for(purpose='operations'):
    key=(id(asyncio.get_running_loop()),purpose,settings.DATABASE_URL)
    lock=locks.setdefault(key,asyncio.Lock())
    async with lock:
      if key not in pools:
        options=conninfo_to_dict(settings.DATABASE_URL).get('options','')
        if purpose=='checkpoints':options+=' -c search_path='+settings.LANGGRAPH_SCHEMA
        options+=' -c statement_timeout=15000 -c lock_timeout=3000 -c idle_in_transaction_session_timeout=20000'
        connection=make_conninfo(settings.DATABASE_URL,connect_timeout=3,options=options)
        pool=AsyncConnectionPool(connection,min_size=0,max_size=2,timeout=3,max_waiting=8,
            kwargs={'autocommit':True,'prepare_threshold':0},open=False)
        await pool.open();pools[key]=pool
    return pools[key]


async def close_pools():
    loop=id(asyncio.get_running_loop())
    for key in list(pools):
        if key[0]==loop:await pools.pop(key).close();locks.pop(key,None)
