"""Offline spam-filter experiment on public mail, never on the user's mailbox.

No imports from the app, credentials, network at training time, or deployment.
Raw mail stays ignored under ml/datasets. Archives are read, never extracted.
"""
import argparse
import hashlib
import io
import json
import platform
import re
import tarfile
import time
from collections import Counter
from datetime import datetime, timezone
from email import policy
from email.parser import BytesParser
from html.parser import HTMLParser
from pathlib import Path
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / 'ml/datasets/spamassassin'
BASE = 'https://spamassassin.apache.org/old/publiccorpus/'
FILES = {'20030228_easy_ham.tar.bz2': 0, '20030228_hard_ham.tar.bz2': 0,
         '20030228_spam.tar.bz2': 1}
MANIFEST = Path(__file__).with_name('public_email_manifest.json')


def sha(data):
    return hashlib.sha256(data).hexdigest()


class PlainHTML(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts, self.hidden = [], 0

    def handle_starttag(self, tag, attrs):
        if tag in ('script', 'style'): self.hidden += 1

    def handle_endtag(self, tag):
        if tag in ('script', 'style'): self.hidden = max(0, self.hidden - 1)

    def handle_data(self, data):
        if not self.hidden: self.parts.append(data)


def mail_text(raw):
    message = BytesParser(policy=policy.default).parsebytes(raw)
    plain, html = [], []
    for part in message.walk():
        if part.get_content_disposition() == 'attachment': continue
        kind = part.get_content_type()
        if kind not in ('text/plain', 'text/html'): continue
        data = part.get_payload(decode=True) or b''
        try:
            text = data[:100_000].decode(part.get_content_charset() or 'utf-8', errors='replace')
        except LookupError:
            text = data[:100_000].decode('utf-8', errors='replace')
        if kind == 'text/plain': plain.append(text)
        else:
            parser = PlainHTML(); parser.feed(text); html.extend(parser.parts)
    # Exclude transport headers, addresses, corpus filenames and known spam-filter headers.
    return (str(message.get('Subject', '')) + '\n' + '\n'.join(plain or html))[:30_000]


def group_key(text):
    text = text.casefold()
    text = re.sub(r'https?://\S+|www\.\S+', ' URL ', text)
    text = re.sub(r'[\w.+-]+@[\w.-]+', ' EMAIL ', text)
    text = re.sub(r'\d+', ' NUM ', text)
    return sha(re.sub(r'\s+', ' ', text).strip().encode())


def download():
    DATA.mkdir(parents=True, exist_ok=True)
    expected = json.loads(MANIFEST.read_text())['archives'] if MANIFEST.exists() else {}
    records = {}
    for name in FILES:
        target = DATA / name
        if not target.exists():
            with urlopen(BASE + name, timeout=30) as response:
                data = response.read(8_000_001)
            if len(data) > 8_000_000: raise ValueError('Archive download too large')
            if name in expected and sha(data) != expected[name]['sha256']:
                raise ValueError('Upstream archive checksum changed')
            target.write_bytes(data)
        data = target.read_bytes()
        if name in expected and sha(data) != expected[name]['sha256']:
            raise ValueError('Cached archive checksum mismatch')
        records[name] = {'url': BASE + name, 'sha256': sha(data), 'bytes': len(data)}
    if not MANIFEST.exists():
        MANIFEST.write_text(json.dumps({'version': 'spamassassin-20030228-v1',
            'source': BASE + 'readme.html', 'rights': 'Copyright remains with original senders; public corpus offered for spam-filter testing. Raw mail is not redistributed.',
            'archives': records}, indent=2) + '\n', encoding='utf-8')
    return records


def load():
    manifest = json.loads(MANIFEST.read_text())
    rows, seen, conflicts = [], {}, set()
    for name, label in FILES.items():
        if (DATA / name).stat().st_size > 8_000_000: raise ValueError('Cached archive too large')
        data = (DATA / name).read_bytes()
        if sha(data) != manifest['archives'][name]['sha256']: raise ValueError('Checksum mismatch')
        total = 0
        with tarfile.open(fileobj=io.BytesIO(data), mode='r:bz2') as archive:
            for index, member in enumerate(archive):
                if index > 5000: raise ValueError('Too many entries')
                total += member.size
                if member.size > 2_000_000 or total > 60_000_000: raise ValueError('Archive exceeds bound')
                if not member.isfile() or not re.fullmatch(r'\d+\.[a-f0-9]+', Path(member.name).name): continue
                text = mail_text(archive.extractfile(member).read())
                key = group_key(text)
                if key in seen and seen[key] != label: conflicts.add(key)
                seen[key] = label
                rows.append({'id': sha((name + ':' + member.name).encode()),
                    'text': text, 'label': label, 'source': name, 'group': key})
    raw_count = len(rows)
    # Keep one normalized template per label, excluding any template with inconsistent labels.
    unique = {r['group']: r for r in rows if r['group'] not in conflicts}
    return sorted(unique.values(), key=lambda r: r['id']), {
        'raw_messages': raw_count, 'unique_templates': len(unique),
        'removed_duplicates_or_conflicts': raw_count - len(unique), 'conflicting_groups': len(conflicts)}


def run():
    import numpy as np
    import sklearn
    from sklearn.decomposition import TruncatedSVD
    from sklearn.dummy import DummyClassifier
    from sklearn.feature_extraction.text import TfidfVectorizer
    from sklearn.linear_model import LogisticRegression
    from sklearn.metrics import (average_precision_score, classification_report, confusion_matrix,
                                 f1_score, precision_recall_curve, auc)
    from sklearn.model_selection import StratifiedGroupKFold
    from sklearn.naive_bayes import MultinomialNB
    from sklearn.pipeline import Pipeline, FeatureUnion
    from sklearn.preprocessing import Normalizer
    from threadpoolctl import threadpool_limits

    rows, cleaning = load()
    y = np.array([r['label'] for r in rows]); groups = np.array([r['group'] for r in rows])
    # Source-aware stratification avoids an accidental holdout without hard ham.
    strata = np.array([r['source'] for r in rows])
    split = StratifiedGroupKFold(5, shuffle=True, random_state=42)
    rest, test = next(split.split(y, strata, groups))
    train_rel, val_rel = next(StratifiedGroupKFold(4, shuffle=True, random_state=43).split(
        rest, strata[rest], groups[rest]))
    train, val = rest[train_rel], rest[val_rel]
    for a, b in ((train, val), (train, test), (val, test)):
        assert not set(groups[a]) & set(groups[b])
    word = lambda: TfidfVectorizer(ngram_range=(1, 2), min_df=2, max_df=.98, max_features=20_000, sublinear_tf=True)
    lr = lambda: LogisticRegression(C=2, max_iter=500, random_state=42)
    candidates = {
        'majority': Pipeline([('tfidf', word()), ('classifier', DummyClassifier(strategy='most_frequent'))]),
        'tfidf_naive_bayes': Pipeline([('tfidf', word()), ('classifier', MultinomialNB(alpha=.5))]),
        'tfidf_logistic': Pipeline([('tfidf', word()), ('classifier', lr())]),
        'lsa128_logistic': Pipeline([('tfidf', word()), ('embedding', TruncatedSVD(128, random_state=42)), ('norm', Normalizer()), ('classifier', lr())]),
        'word_char_hybrid_logistic': Pipeline([('features', FeatureUnion([
            ('word', word()), ('char', TfidfVectorizer(analyzer='char_wb', ngram_range=(3,5), min_df=3, max_features=30_000, sublinear_tf=True))])), ('classifier', lr())]),
    }
    texts = [r['text'] for r in rows]
    results = {}
    with threadpool_limits(limits=2):
        for name, model in candidates.items():
            started = time.perf_counter(); model.fit([texts[i] for i in train], y[train])
            fit_ms = (time.perf_counter() - started) * 1000
            scores = {}
            for tag, indices in [('validation', val), ('test', test)]:
                started = time.perf_counter()
                probabilities = model.predict_proba([texts[i] for i in indices])[:,1]
                elapsed = (time.perf_counter() - started)*1000
                predictions = (probabilities >= .5).astype(int)
                precision, recall, _ = precision_recall_curve(y[indices], probabilities)
                scores[tag] = {'samples': len(indices), 'threshold': .5,
                    'macro_f1': float(f1_score(y[indices], predictions, average='macro')),
                    'average_precision': float(average_precision_score(y[indices], probabilities)),
                    'pr_auc_trapezoidal': float(auc(recall, precision)),
                    'classification_report': classification_report(y[indices], predictions, target_names=['ham','spam'], output_dict=True, zero_division=0),
                    'confusion_matrix_labels': ['ham','spam'], 'confusion_matrix': confusion_matrix(y[indices], predictions, labels=[0,1]).tolist(),
                    'batch_predict_ms': elapsed, 'amortized_ms_per_message': elapsed/len(indices)}
            params = {k: v for k, v in model.get_params(deep=True).items() if isinstance(v,(str,int,float,bool,type(None),tuple))}
            results[name] = {'config': params, 'config_sha256': sha(json.dumps(params,sort_keys=True).encode()), 'fit_ms': fit_ms, **scores}
            print(json.dumps({'model': name, 'validation_macro_f1': scores['validation']['macro_f1'], 'test_macro_f1': scores['test']['macro_f1']}), flush=True)
    selected = max(results, key=lambda n: (results[n]['validation']['macro_f1'], n))
    report = {'version': 'public-email-classification-v1', 'generated_at': datetime.now(timezone.utc).isoformat(),
        'dataset': json.loads(MANIFEST.read_text()), 'cleaning': cleaning, 'seed': [42,43],
        'split_protocol': '60/20/20 approximately; normalized template groups and source stratification; vocabulary/SVD fit on train only. Fixed hyperparameters and 0.5 threshold. Select on validation only; test reported once.',
        'splits': {tag: {'samples': len(ids), 'labels': dict(Counter(str(y[i]) for i in ids)),
            'sample_ids_sha256': sha('\n'.join(sorted(rows[i]['id'] for i in ids)).encode())}
            for tag,ids in [('train',train),('validation',val),('test',test)]},
        'models': results, 'selected_on_validation': selected, 'deployment': 'EXPERIMENT_ONLY',
        'provider_calls': 0, 'private_training_messages': 0, 'training_script_sha256': sha(Path(__file__).read_bytes()),
        'environment': {'python': platform.python_version(), 'sklearn': sklearn.__version__, 'numpy': np.__version__, 'cpu_threads':2},
        'limitations': ['Historical mainly English public spam corpus; not Portuguese LifeFlow categories/priorities.',
            'Normalization reduces exact/template leakage; no guarantee against semantic near duplicates or author leakage.',
            'Single holdout; no production quality claim or automatic deployment.',
            'LSA is a local learned latent embedding, not a pretrained Transformer. LLM/Transformer not evaluated on this corpus to preserve quota and avoid unjustified downloads.',
            'Latency is measured on this computer in batch; amortized timing is not online p95. Cost is local CPU, no provider charges.']}
    output = Path(__file__).with_name('public_email_results.json')
    output.write_text(json.dumps(report,indent=2) + '\n', encoding='utf-8')
    return report


if __name__ == '__main__':
    parser = argparse.ArgumentParser(); parser.add_argument('--download', action='store_true')
    args = parser.parse_args()
    if args.download: print(json.dumps(download(),indent=2))
    else: run()
