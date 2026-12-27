# Sony WH-1000XM6

A plugin for [Sunmao](https://github.com/shinyypig/Sunmao), a macOS menu bar app that runs
small plugins.

Makes Sony WH-1000XM6 headphones feel more like AirPods on a Mac.

- An item in the menu bar while they are connected, and none otherwise.
- The menu shows the battery, and so does a card at the top right when they connect.
- Switch between Noise Cancelling, Adaptive, Ambient Sound and Off in the menu or with a
  shortcut. Pressing the button on the headphones shows the new mode on the Mac, too.
- The card also shows when the battery is low.
- Equalizer presets with their curves, and DSEE Extreme. They unfold in the menu, which stays open to compare how
  they sound. The headphones tell only the curve in use, so a preset shows its own once it was
  chosen.

Adaptive is what Sony calls Auto Ambient Sound. Firmware updates, resetting the headphones and
LDAC, which macOS does not have, are left out.

The headphones let one app at a time control them. If the menu says so, close Sound Connect on
your phone.

## Settings

| Setting | Default |
| --- | --- |
| Switch noise control | <kbd>⌃</kbd><kbd>⌥</kbd><kbd>N</kbd> |
| Ambient sound level | 20 |
| Focus on voices | off |
| Show when the battery is low | on |

## Install

In Sunmao: Settings, the + below the list, then `shinyypig/sunmao-plugin-sony-xm6`.
Needs Sunmao 0.2.0 or later. Pair the
headphones in System Settings > Bluetooth first. macOS asks whether Sunmao may use Bluetooth.

## Permissions

- `bluetooth`: see whether the headphones are connected, disconnect and control them
- `ui`: the menu bar item, cards, and messages
- `hotkey`: the shortcut

Nothing is sent anywhere but to the headphones.

## Development

Sony does not document the protocol. It was worked out by
[Muffle](https://github.com/sarzgit/muffle) and
[SonyHeadphonesClient](https://github.com/mos9527/SonyHeadphonesClient). The plugin sends only
commands on a fixed list. It is not affiliated with Sony.

This repository is a copy of [`plugins/sony-xm6`](https://github.com/shinyypig/Sunmao/tree/main/plugins/sony-xm6)
in the main repository. Please send issues and pull requests there.

## License

MIT
