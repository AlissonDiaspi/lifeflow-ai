"""Local operator report. No web endpoint, SDK imports or private content queries."""
import argparse
import asyncio
import json
import math
import sys
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from psycopg import AsyncConnection
from psycopg.rows import dict_row
from app.core.config import settings


def percentile(values, fraction):
    if not values: return None
    values = sorted(values); position = (len(values)-1)*fraction
    low = math.floor(position); high = math.ceil(position)
    return values[low] + (values[high]-values[low])*(position-low)


def aggregate(rows):
    groups = defaultdict(list); executions = defaultdict(list)
    for row in rows:
        groups[(row['model'], row['operation'], row['releaseVersion'], row['artifactHash'], row['configHash'])].append(row)
        if row.get('executionId'): executions[row['executionId']].append(row)

    def stats(items):
        durations = [r['metadata']['duration_ms'] for r in items if r['metadata'].get('duration_ms') is not None]
        result = {'attempts': len(items), 'statuses': dict(Counter(r['status'] for r in items)),
            'latency_samples': len(durations), 'p50_ms': percentile(durations,.5), 'p95_ms': percentile(durations,.95)}
        for field in ('input_tokens','output_tokens','thinking_tokens','cached_input_tokens','total_tokens','estimated_usd'):
            values = [r['metadata'][field] for r in items if r['metadata'].get(field) is not None]
            result[field] = {'known_sum': sum(values) if values else None, 'known_samples': len(values),
                             'unknown_samples': len(items)-len(values)}
        return result
    return {'totals': stats(rows), 'groups': [{'model': k[0], 'operation': k[1], 'release': k[2],
        'artifact_hash': k[3], 'config_hash': k[4], **stats(items)} for k,items in sorted(groups.items())],
        'agent_executions': [{'execution_id': key, **stats(items)} for key,items in sorted(executions.items())],
        'interpretation': 'RETURNED means SDK returned, not downstream schema/answer correctness. STARTED has unknown outcome. Costs are optional operator estimates; partial known sums are not total spend. Agent totals include correlated model calls only, not end-to-end task latency or tool fees.'}


async def report(days=1):
    after = datetime.now(timezone.utc)-timedelta(days=days)
    async with await AsyncConnection.connect(settings.DATABASE_URL, connect_timeout=3,
            options='-c statement_timeout=5000', row_factory=dict_row) as conn:
        cursor = await conn.execute('''SELECT "model","operation","releaseVersion","artifactHash","configHash", "executionId","status","metadata"
            FROM "ModelObservation" WHERE "createdAt">=%s ORDER BY "createdAt" DESC,"id" LIMIT 10001''',(after,))
        rows = await cursor.fetchall()
    return {'generated_at': datetime.now(timezone.utc).isoformat(), 'since': after.isoformat(),
            'truncated': len(rows)>10000, 'provider_calls_this_report': 0, **aggregate(rows[:10000])}


if __name__ == '__main__':
    if sys.platform == 'win32': asyncio.set_event_loop_policy(asyncio.WindowsSelectorEventLoopPolicy())
    parser = argparse.ArgumentParser(); parser.add_argument('--days',type=int,choices=range(1,91),default=1)
    parser.add_argument('--output',type=Path); args = parser.parse_args()
    result = json.dumps(asyncio.run(report(args.days)), indent=2)
    if args.output: args.output.write_text(result+'\n',encoding='utf-8')
    print(result)
