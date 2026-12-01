"""Parser/leakage regression fixtures, not model-quality ground truth."""
import importlib.util
from pathlib import Path

path=Path(__file__).resolve().parents[3]/'ml/evaluation/public_email_benchmark.py'
spec=importlib.util.spec_from_file_location('public_email_benchmark',path)
benchmark=importlib.util.module_from_spec(spec); spec.loader.exec_module(benchmark)


def test_unknown_charset_and_html_are_read_as_inert_text_without_transport_headers():
    raw=b'From: hidden@example.test\nX-Spam-Status: YES\nSubject: Public test\nContent-Type: text/html; charset=default_charset\n\n<p>Visible</p><script>fetch("evil")</script><style>secret</style>'
    text=benchmark.mail_text(raw)
    assert 'Visible' in text and 'Public test' in text
    assert all(value not in text for value in ('hidden@example.test','X-Spam-Status','fetch','secret'))


def test_template_grouping_prevents_number_url_and_address_variants_crossing_splits():
    a='Offer 123 https://example.test/a write to a@example.test'
    b='OFFER 456 https://another.test/b write to b@another.test'
    assert benchmark.group_key(a)==benchmark.group_key(b)


def test_attachment_content_is_excluded_from_training_text():
    raw=b'Subject: Public test\nContent-Type: multipart/mixed; boundary=X\n\n--X\nContent-Type: text/plain\n\nVisible body\n--X\nContent-Type: text/plain\nContent-Disposition: attachment\n\nSecret attachment\n--X--'
    text=benchmark.mail_text(raw)
    assert 'Visible body' in text and 'Secret attachment' not in text
