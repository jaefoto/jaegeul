"""Build-time only: Finder drag-install layout, without opening Finder."""
from pathlib import Path
import getpass
import shutil
import struct
import subprocess
import sys
import tempfile
import unicodedata
import dmgbuild
import dmgbuild.core
from ds_store import DSStore
from mac_alias import Alias, Bookmark, URL, kBookmarkCNIDPath, kBookmarkPath, kBookmarkVolumePath, kBookmarkVolumeURL, osx

source, output, name = sys.argv[1:]
apps = list(Path(source).glob('*.app'))
if len(apps) != 1:
    raise SystemExit('Exactly one editor app is required')

with tempfile.TemporaryDirectory(prefix='jaegeul-dmg-assets-') as temporary:
    assets = Path(temporary)
    helper = assets / 'dmg-assets'
    subprocess.run(['xcrun', 'swiftc', str(Path(__file__).with_name('dmg-assets.swift')), '-o', str(helper)], check=True)
    subprocess.run([str(helper), str(assets)], check=True)
    mounted = []

    # Keep the working volume private and prevent Finder from opening it.
    hdiutil = dmgbuild.core.hdiutil

    def image_command(command, *args, **kwargs):
        if command == 'attach':
            args = ('-noautoopen', '-mountroot', str(assets), *args)
        return hdiutil(command, *args, **kwargs)

    dmgbuild.core.hdiutil = image_command

    def prepare_background(mount, _options):
        mounted.append(Path(mount))
        # Never write the default bookmark: replaced records can survive in .DS_Store.
        shutil.copyfile(Path(__file__).with_name('dmg-background.png'), Path(mount) / '.background.png')

    def finish_layout(event):
        if event.get('type') != 'operation::finished' or event.get('operation') != 'dsstore::create':
            return
        mount = mounted[0]
        background = mount / '.background.png'
        # The volume UUID and file ID identify the target even at another mount
        # point. The fallback paths must refer to the installed volume, never
        # the build directory or a nested bookmark to the original disk image.
        volume = Path('/Volumes') / unicodedata.normalize('NFC', name)
        alias = Alias.for_file(unicodedata.normalize('NFC', str(background)))
        alias.volume.posix_path = str(volume)
        alias_data = bytearray(alias.to_bytes())
        # A v2 AliasRecord has a 28-byte Pascal string after its 10-byte header.
        # mac_alias can split a UTF-8 character there. Keep the full APFS spelling
        # in the Unicode tag, which macOS uses to locate a remounted volume.
        if alias.version == 2 and len(alias.volume.name) > 27:
            short = volume.name.encode('utf-8')[:27].decode('utf-8', 'ignore')
            struct.pack_into('>28p', alias_data, 10, short.encode('utf-8'))
        # Bookmark.for_file compares path components against statfs verbatim.
        actual = Path(osx.statfs(str(background)).f_mntonname.decode('utf-8'))
        bookmark = Bookmark.for_file(str(actual / background.name))
        if bookmark[kBookmarkPath] != [background.name] or bookmark[kBookmarkCNIDPath] != [background.stat().st_ino]:
            raise RuntimeError('Invalid background target on the disk image')
        bookmark[kBookmarkVolumePath] = str(volume)
        bookmark[kBookmarkVolumeURL] = URL(volume.as_uri() + '/')
        with DSStore.open(str(mount / '.DS_Store'), 'r+') as store:
            settings = store['.']['icvp']
            settings['backgroundType'] = 2
            settings['backgroundImageAlias'] = bytes(alias_data)
            store['.']['icvp'] = settings
            store['.']['pBBk'] = bookmark
        layout = (mount / '.DS_Store').read_bytes().lower()
        if any(getpass.getuser().lower().encode(encoding) in layout for encoding in ('utf-8', 'utf-16-le', 'utf-16-be')):
            raise RuntimeError('The disk image layout contains the name of the user who built it')

    image = assets / 'installer.dmg'
    dmgbuild.build_dmg(str(image), name, settings={
        # ULMO is supported since macOS 10.15; the app requires macOS 13 or newer.
        # LZMA keeps the rhwp engine/fonts within the existing 300 MB installer limit.
        'format': 'ULMO', 'compression_level': 9, 'filesystem': 'APFS',
        'files': [str(apps[0]), str(assets / '응용 프로그램')],
        # The window height includes Finder's title bar (about 28-32pt), so the 800x480pt design gets
        # 40pt of matching bottom padding (dmg-background.png is 800x520pt) and the window is 520pt tall.
        'background': None, 'window_rect': ((180, 180), (800, 520)),
        'icon_locations': {apps[0].name: (200, 245), '응용 프로그램': (600, 245)},
        'icon_size': 96, 'text_size': 13, 'show_icon_preview': True,
        'show_toolbar': False, 'show_sidebar': False, 'show_status_bar': False,
        'default_view': 'icon-view', 'include_icon_view_settings': True,
        'create_hook': prepare_background,
    }, callback=finish_layout)
    shutil.move(image, output)
