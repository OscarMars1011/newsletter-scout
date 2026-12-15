"""Publish a bounded JSON response for a dashboard-initiated GitHub Action."""
import argparse
import csv
import json
import re
from pathlib import Path


def publish(request_id, keyword, days, source=Path('results'), destination=Path('data')):
    if not re.fullmatch(r'(?:[0-9]{1,20}|[0-9a-f-]{36})', request_id):
        raise ValueError('Invalid request ID')
    run = json.loads((source / 'run.json').read_text(encoding='utf-8'))
    with (source / 'newsletters.csv').open(encoding='utf-8-sig', newline='') as stream:
        rows = list(csv.DictReader(stream))[:500]
    status = run.get('status', 'failed')
    payload = {'id':request_id, 'query':keyword, 'days':int(days), 'generated_utc':run.get('generated_utc'), 'status':status,
               'results':rows, 'diagnostics':{key:run.get(key) for key in ('candidates','sites_checked','site_failures','matches','errors')}}
    destination.mkdir(parents=True, exist_ok=True)
    target = destination / f'{request_id}.json'
    target.write_text(json.dumps(payload, ensure_ascii=False), encoding='utf-8')
    (destination / 'latest.json').write_text(json.dumps(payload, ensure_ascii=False), encoding='utf-8')
    return target


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--request-id', required=True)
    parser.add_argument('--keyword', required=True)
    parser.add_argument('--days', required=True, type=int)
    args = parser.parse_args()
    publish(args.request_id, args.keyword, args.days)
