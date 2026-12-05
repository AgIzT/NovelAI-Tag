"""Prepare or upload WebP 80 previews for images in the public community catalogue."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import io
import json
from pathlib import Path
import re
from urllib.error import URLError
from urllib.request import Request, urlopen

from PIL import Image, ImageOps

from tools import sync_r2


SITE = 'https://novelai.quicktagcloud.com'
MEDIA = 'https://novelai-strings.quicktagcloud.com'
BUCKET = 'novelai-strings'
MANIFEST = 'community/preview-webp-q80.json'
JPEG_KEY = re.compile(r'community/(img|protected-img)/[0-9a-f-]{8,40}/[1-9]\d*\.jpg', re.I)
PUBLIC_CACHE = 'public, max-age=31536000, immutable'
PRIVATE_CACHE = 'private, no-store'


def fetch(url, maximum):
    request = Request(url, headers={'User-Agent': 'Mozilla/5.0'})
    with urlopen(request, timeout=30) as response:
        if response.geturl() != url:
            raise ValueError('unexpected redirect')
        data = response.read(maximum + 1)
    if not data or len(data) > maximum:
        raise ValueError('unexpected source size')
    return data


def catalogue():
    data = json.loads(fetch(f'{SITE}/api/community', 4 * 1024 * 1024))
    sources = {}
    unsupported = 0
    for entry in data['entries']:
        for image in entry.get('images', []):
            image = image if isinstance(image, dict) else {'file': image}
            file = image.get('file') or ''
            if file.endswith('.webp'):
                continue
            for origin, prefix in ((MEDIA + '/', 'img'), ('/r2/', 'protected-img')):
                key = file.removeprefix(origin)
                match = JPEG_KEY.fullmatch(key)
                if match and match[1] == prefix and key.split('/')[2] == str(entry['id']):
                    absolute = file if prefix == 'img' else SITE + file
                    original = image.get('original') or ''
                    if original in tuple(file[:-4] + '.orig.' + suffix for suffix in ('png', 'jpg', 'jpeg', 'webp')):
                        original = original if prefix == 'img' else SITE + original
                    else:
                        original = ''
                    sources[key] = (absolute, original)
                    break
            else:
                unsupported += 1
    return sources, unsupported


def webp_key(jpeg_key):
    return jpeg_key[:-4] + '.preview-q80.webp'


def checksum(data):
    return hashlib.sha256(data).hexdigest()


def make_preview(directory, entry):
    key, (url, original) = entry
    try:
        jpeg = fetch(url, 3 * 1024 * 1024)
        master = jpeg
        if original:
            try:
                master = fetch(original, 10 * 1024 * 1024)
            except (OSError, ValueError):
                pass
        with Image.open(io.BytesIO(master)) as image:
            frame = ImageOps.exif_transpose(image).convert('RGBA')
        frame.thumbnail((1100, 1100), Image.Resampling.LANCZOS)
        rgb = Image.new('RGB', frame.size, 'white')
        rgb.paste(frame, mask=frame.getchannel('A'))
        target = directory / webp_key(key)
        target.parent.mkdir(parents=True, exist_ok=True)
        rgb.save(target, 'WEBP', quality=80)
        with Image.open(target) as verified:
            verified.load()
            if verified.format != 'WEBP' or verified.size != frame.size:
                raise ValueError('WebP verification failed')
        body = target.read_bytes()
        return dict(jpegKey=key, sha256=checksum(body), jpegBytes=len(jpeg), webpBytes=len(body),
                    fromOriginal=master is not jpeg)
    except (OSError, ValueError) as error:
        return dict(jpegKey=key, error=str(error))


def prepare(directory):
    sources, unsupported = catalogue()
    print(f'Preparing {len(sources)} public JPEGs, unsupported: {unsupported}', flush=True)
    directory.mkdir(parents=True, exist_ok=False)
    with ThreadPoolExecutor(max_workers=10) as pool:
        results = list(pool.map(lambda entry: make_preview(directory, entry), sorted(sources.items())))
    prepared = [item for item in results if 'error' not in item]
    report = dict(version=1, unsupported=unsupported, prepared=prepared,
                  failed=[item for item in results if 'error' in item])
    (directory / 'plan.json').write_text(json.dumps(report, indent=2), encoding='utf-8')
    print(json.dumps({
        'prepared': len(prepared), 'protected': sum('/protected-img/' in row['jpegKey'] for row in prepared),
        'fromOriginal': sum(row['fromOriginal'] for row in prepared), 'failed': len(report['failed']),
        'jpegBytes': sum(row['jpegBytes'] for row in prepared), 'webpBytes': sum(row['webpBytes'] for row in prepared),
    }), flush=True)
    return not report['failed'] and not unsupported


def upload_preview(client, directory, item):
    key = webp_key(item['jpegKey'])
    body = (directory / key).read_bytes()
    sha = checksum(body)
    if item['sha256'] != sha or len(body) != item['webpBytes']:
        raise ValueError(f'changed local WebP: {key}')
    cache = PRIVATE_CACHE if '/protected-img/' in key else PUBLIC_CACHE
    try:
        status, _, _ = client.put_bytes(key, body, sha, 'image/webp', cache, if_none_match='*')
        if status not in (200, 201, 412):
            raise RuntimeError(f'PUT {key}: {status}')
    except (OSError, URLError):
        # The response may have been lost after R2 committed the object.
        pass
    status, headers, _ = client.head(key)
    if (status != 200 or headers.get('content-type') != 'image/webp' or
            headers.get('content-length') != str(len(body)) or headers.get('x-amz-meta-sha256') != sha):
        raise RuntimeError(f'HEAD verification failed: {key} ({status})')
    return item['jpegKey']


def register(client, keys):
    for _ in range(3):
        status, headers, previous = client.get(MANIFEST)
        old = set()
        if status == 200:
            manifest = json.loads(previous)
            if (manifest.get('version') != 1 or not isinstance(manifest.get('jpegKeys'), list) or
                    not all(isinstance(key, str) and JPEG_KEY.fullmatch(key) for key in manifest['jpegKeys'])):
                raise ValueError('unexpected remote manifest')
            old.update(manifest['jpegKeys'])
            if keys <= old:
                return len(old)
            condition = {'if_match': headers.get('etag')}
            if not condition['if_match']:
                raise RuntimeError('manifest lacks ETag')
        elif status == 404:
            condition = {'if_none_match': '*'}
        else:
            raise RuntimeError(f'manifest GET: {status}')
        body = json.dumps({'version': 1, 'jpegKeys': sorted(old | keys)}).encode()
        status, _, _ = client.put_bytes(MANIFEST, body, checksum(body), 'application/json', PRIVATE_CACHE, **condition)
        if status not in (200, 201, 412):
            raise RuntimeError(f'manifest PUT: {status}')
        # Read back to confirm registration, also when another writer won.
    status, _, body = client.get(MANIFEST)
    if status == 200 and keys <= set(json.loads(body)['jpegKeys']):
        return len(json.loads(body)['jpegKeys'])
    raise RuntimeError('manifest registration was not confirmed')


def upload(directory):
    report = json.loads((directory / 'plan.json').read_text(encoding='utf-8'))
    if report['version'] != 1:
        raise ValueError('unexpected plan version')
    sources, unsupported = catalogue()
    candidates = [item for item in report['prepared'] if item['jpegKey'] in sources]
    if not candidates:
        raise RuntimeError('no prepared source is still public')
    config = sync_r2.load_config(required=True)
    with ThreadPoolExecutor(max_workers=8) as pool:
        client = sync_r2.R2Client({**config, 'bucket': BUCKET})
        try:
            keys = set(pool.map(lambda item: upload_preview(client, directory, item), candidates))
            registered = register(client, keys)
        finally:
            client.close()
    print(json.dumps({'verified': len(keys), 'registered': registered,
                      'noLongerPublic': len(report['prepared']) - len(candidates),
                      'pending': len(set(sources) - keys), 'unsupported': unsupported}), flush=True)
    return not (set(sources) - keys) and not unsupported


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out', required=True, type=Path, help='A directory inside output/')
    parser.add_argument('--upload', action='store_true', help='Upload the previously prepared plan')
    args = parser.parse_args()
    directory = args.out.resolve()
    if sync_r2.ROOT.resolve() / 'output' not in directory.parents:
        parser.error('--out must be inside the repository output directory')
    return 0 if (upload(directory) if args.upload else prepare(directory)) else 1


if __name__ == '__main__':
    raise SystemExit(main())
