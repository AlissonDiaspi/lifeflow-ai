"""Bounded, offline parsing in a disposable process. Never opens links or executes files."""
import base64
import io
import json
import logging
import re
import sys
import zipfile
from pathlib import PurePosixPath
from defusedxml import ElementTree

MAX_BYTES=10*1024*1024
MAX_CHARS=200000

class ExtractionError(ValueError):
    pass

def clean(value):
    return value.replace('\x00','').replace('\r\n','\n').replace('\r','\n').strip()

def extract(data,kind):
    if not data or len(data)>MAX_BYTES:raise ExtractionError('FILE_SIZE_INVALID')
    segments=[]
    metadata={'format':kind,'extractor':'document-extract-v1','ocr':False}
    total=0
    def add(location,text):
        nonlocal total
        text=clean(text)
        if not text:return
        total+=len(text)
        if total>MAX_CHARS:raise ExtractionError('DOCUMENT_TEXT_LIMIT')
        segments.append({'location':location,'text':text})
    if kind in ('txt','md'):
        try:text=data.decode('utf-8-sig',errors='strict')
        except UnicodeDecodeError:raise ExtractionError('TEXT_ENCODING_INVALID') from None
        if re.search(r'[\x00-\x08\x0b\x0c\x0e-\x1f]',text):raise ExtractionError('TEXT_BINARY_CONTENT')
        for n,paragraph in enumerate(re.split(r'\n\s*\n',text.replace('\r\n','\n'))):add('paragraph:'+str(n+1),paragraph)
    elif kind=='docx':
        try:
            with zipfile.ZipFile(io.BytesIO(data)) as archive:
                infos=archive.infolist()
                if len(infos)>512 or sum(i.file_size for i in infos)>20*1024*1024:raise ExtractionError('DOCX_EXPANSION_LIMIT')
                for item in infos:
                    path=PurePosixPath(item.filename)
                    if path.is_absolute() or '..' in path.parts or '\\' in item.filename or item.flag_bits&1:raise ExtractionError('DOCX_ENTRY_INVALID')
                    if item.file_size>10*1024*1024 or item.file_size>max(1,item.compress_size)*200:raise ExtractionError('DOCX_EXPANSION_LIMIT')
                    if item.filename.lower().endswith(('.bin','.exe','.js','.vbs')):raise ExtractionError('DOCX_ACTIVE_CONTENT')
                names=set(archive.namelist())
                if 'word/document.xml' not in names or '[Content_Types].xml' not in names:raise ExtractionError('DOCX_FORMAT_INVALID')
                root=ElementTree.fromstring(archive.read('word/document.xml'),forbid_dtd=True)
                ns='{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
                for n,paragraph in enumerate(root.iter(ns+'p')):
                    add('paragraph:'+str(n+1),''.join((node.text or '') if node.tag==ns+'t' else '\t' if node.tag==ns+'tab' else '\n' if node.tag==ns+'br' else '' for node in paragraph.iter()))
                if 'docProps/core.xml' in names:
                    core=ElementTree.fromstring(archive.read('docProps/core.xml'),forbid_dtd=True)
                    for name,tag in [('title','{http://purl.org/dc/elements/1.1/}title'),('author','{http://purl.org/dc/elements/1.1/}creator')]:
                        value=core.findtext(tag)
                        if value:metadata[name]=clean(value)[:300]
        except ExtractionError:raise
        except Exception:raise ExtractionError('DOCX_FORMAT_INVALID') from None
    elif kind=='pdf':
        from pypdf import PdfReader,Configuration,apply_configuration
        if not data.startswith(b'%PDF-'):raise ExtractionError('PDF_FORMAT_INVALID')
        limits=Configuration(maximum_declared_stream_length=2*1024*1024,array_based_stream_maximum_output_length=2*1024*1024,zlib_maximum_output_length=2*1024*1024,lzw_maximum_output_length=2*1024*1024,run_length_maximum_output_length=2*1024*1024,stream_decoding_work_maximum_length=8*1024*1024,stream_parsing_work_maximum_count=100000,page_tree_maximum_entries=1000,page_tree_maximum_page_entries=1000,annotations_maximum_per_page=1000,xform_maximum_invocations_per_extraction=100,jbig2dec_binary=None)
        try:
            with apply_configuration(limits):
                reader=PdfReader(io.BytesIO(data),strict=True)
                if reader.is_encrypted:raise ExtractionError('PDF_ENCRYPTED')
                root=reader.trailer['/Root']
                if any(key in root for key in ('/OpenAction','/AA','/JavaScript')):raise ExtractionError('PDF_ACTIVE_CONTENT')
                if len(reader.pages)>200:raise ExtractionError('PDF_PAGE_LIMIT')
                metadata['pages']=len(reader.pages)
                for n,page in enumerate(reader.pages):
                    stream=page.get_contents()
                    if stream is not None and len(stream.get_data())>2*1024*1024:raise ExtractionError('PDF_STREAM_LIMIT')
                    add('page:'+str(n+1),page.extract_text() or '')
                info=reader.metadata
                if info and info.title:metadata['title']=clean(str(info.title))[:300]
        except ExtractionError:raise
        except Exception:raise ExtractionError('PDF_FORMAT_INVALID') from None
    else:raise ExtractionError('FORMAT_UNSUPPORTED')
    if not segments:raise ExtractionError('DOCUMENT_NO_TEXT')
    metadata['characters']=total
    return {'segments':segments,'metadata':metadata}

def main():
    logging.disable(logging.CRITICAL)
    try:
        payload=json.loads(sys.stdin.buffer.read(14*1024*1024+1))
        data=base64.b64decode(payload['data'],validate=True)
        result=extract(data,payload['format'])
    except ExtractionError as error:result={'error':str(error)}
    except Exception:result={'error':'DOCUMENT_FORMAT_INVALID'}
    sys.stdout.buffer.write(json.dumps(result,ensure_ascii=False).encode('utf-8'))

if __name__=='__main__':main()
