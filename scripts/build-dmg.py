"""Build-time only: Finder drag-install layout, without opening Finder."""
from pathlib import Path
import getpass
import shutil
import subprocess
import sys
import tempfile
import unicodedata
import dmgbuild
from ds_store import DSStore, DSStoreEntry
from mac_alias import Alias

source, output, name = sys.argv[1:]
apps = list(Path(source).glob('*.app'))
if len(apps) != 1:
    raise SystemExit('Exactly one editor app is required')
# Finder's background bookmark records where the disk image was built, so build it outside the home folder.
with tempfile.TemporaryDirectory(prefix='jaegeul-dmg-assets-', dir='/private/tmp') as temporary:
    assets = Path(temporary)
    helper = assets / 'dmg-assets'
    subprocess.run(['xcrun', 'swiftc', str(Path(__file__).with_name('dmg-assets.swift')), '-o', str(helper)], check=True)
    subprocess.run([str(helper), 'render', str(assets)], check=True)
    mounted = []

    def remember_mount(mount, _options):
        mounted.append(Path(mount))

    def finish_layout(event):
        if event.get('type') != 'operation::finished' or event.get('operation') != 'dsstore::create':
            return
        mount = mounted[0]
        background = mount / '.background.png'
        bookmark = assets / 'background.bookmark'
        subprocess.run([str(helper), 'bookmark', str(background), str(bookmark)], check=True)
        # Native bookmarks resolve Korean APFS volume paths reliably. Normalize both
        # paths for the legacy alias too; mac_alias normalizes only its volume path.
        with DSStore.open(str(mount / '.DS_Store'), 'r+') as store:
            settings = store['.']['icvp']
            settings['backgroundImageAlias'] = Alias.for_file(unicodedata.normalize('NFC', str(background))).to_bytes()
            store['.']['icvp'] = settings
            store.insert(DSStoreEntry('.', b'pBBk', b'blob', bookmark.read_bytes()))
        layout = (mount / '.DS_Store').read_bytes().lower()
        if any(getpass.getuser().lower().encode(encoding) in layout for encoding in ('utf-8', 'utf-16-le', 'utf-16-be')):
            raise SystemExit('The disk image layout contains the name of the user who built it')

    image = assets / 'installer.dmg'
    dmgbuild.build_dmg(str(image), name, settings={
        # ULMO is supported since macOS 10.15; the app requires macOS 13 or newer.
        # LZMA keeps the rhwp engine/fonts within the existing 300 MB installer limit.
        'format': 'ULMO', 'compression_level': 9, 'filesystem': 'APFS',
        'files': [str(apps[0]), str(assets / '응용 프로그램')],
        # The window height includes Finder's title bar (about 28-32pt), so the 800x480pt design gets
        # 40pt of matching bottom padding (dmg-background.png is 800x520pt) and the window is 520pt tall.
        'background': str(Path(__file__).with_name('dmg-background.png')), 'window_rect': ((180, 180), (800, 520)),
        'icon_locations': {apps[0].name: (200, 245), '응용 프로그램': (600, 245)},
        'icon_size': 96, 'text_size': 13, 'show_icon_preview': True,
        'show_toolbar': False, 'show_sidebar': False, 'show_status_bar': False,
        'default_view': 'icon-view', 'include_icon_view_settings': True,
        'create_hook': remember_mount,
    }, callback=finish_layout)
    shutil.move(image, output)
