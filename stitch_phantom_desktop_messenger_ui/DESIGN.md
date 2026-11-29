---
name: Obsidian Whisper
colors:
  surface: '#0a151a'
  surface-dim: '#0a151a'
  surface-bright: '#303b41'
  surface-container-lowest: '#060f15'
  surface-container-low: '#131d23'
  surface-container: '#172127'
  surface-container-high: '#212b32'
  surface-container-highest: '#2c363d'
  on-surface: '#d9e4ec'
  on-surface-variant: '#bccac2'
  inverse-surface: '#d9e4ec'
  inverse-on-surface: '#283238'
  outline: '#86948d'
  outline-variant: '#3d4a44'
  surface-tint: '#59dcb5'
  primary: '#59dcb5'
  on-primary: '#00382a'
  primary-container: '#00a884'
  on-primary-container: '#003427'
  inverse-primary: '#006b53'
  secondary: '#6cd9bc'
  on-secondary: '#00382c'
  secondary-container: '#2ba287'
  on-secondary-container: '#003026'
  tertiary: '#70d2ff'
  on-tertiary: '#003547'
  tertiary-container: '#2a9fcc'
  on-tertiary-container: '#003143'
  error: '#ffb4ab'
  on-error: '#690005'
  error-container: '#93000a'
  on-error-container: '#ffdad6'
  primary-fixed: '#79f9d0'
  primary-fixed-dim: '#59dcb5'
  on-primary-fixed: '#002117'
  on-primary-fixed-variant: '#00513e'
  secondary-fixed: '#89f6d7'
  secondary-fixed-dim: '#6cd9bc'
  on-secondary-fixed: '#002019'
  on-secondary-fixed-variant: '#005141'
  tertiary-fixed: '#c0e8ff'
  tertiary-fixed-dim: '#70d2ff'
  on-tertiary-fixed: '#001e2b'
  on-tertiary-fixed-variant: '#004d66'
  background: '#0a151a'
  on-background: '#d9e4ec'
  surface-variant: '#2c363d'
typography:
  headline-lg:
    fontFamily: Inter
    fontSize: 1.25rem
    fontWeight: '600'
    lineHeight: 1.5rem
  headline-md:
    fontFamily: Inter
    fontSize: 1.125rem
    fontWeight: '500'
    lineHeight: 1.375rem
  headline-sm:
    fontFamily: Inter
    fontSize: 1rem
    fontWeight: '500'
    lineHeight: 1.25rem
  body-lg:
    fontFamily: Inter
    fontSize: 0.9375rem
    fontWeight: '400'
    lineHeight: 1.25rem
  body-md:
    fontFamily: Inter
    fontSize: 0.875rem
    fontWeight: '400'
    lineHeight: 1.1875rem
  body-sm:
    fontFamily: Inter
    fontSize: 0.8125rem
    fontWeight: '400'
    lineHeight: 1.0625rem
  label-md:
    fontFamily: Inter
    fontSize: 0.75rem
    fontWeight: '500'
    lineHeight: 0.9375rem
    letterSpacing: 0.01em
  label-sm:
    fontFamily: Inter
    fontSize: 0.6875rem
    fontWeight: '400'
    lineHeight: 0.875rem
rounded:
  sm: 0.25rem
  DEFAULT: 0.5rem
  md: 0.75rem
  lg: 1rem
  xl: 1.5rem
  full: 9999px
spacing:
  gutter: 0rem
  margin: 0rem
  space-xs: 0.25rem
  space-sm: 0.5rem
  space-md: 0.75rem
  space-lg: 1rem
  space-xl: 1.5rem
---

## Brand & Style

This design system delivers an authentic, utilitarian desktop messaging interface calibrated for long reading sessions and rapid-fire communication in low-light environments. The aesthetic adheres strictly to pragmatic, restrained desktop design: dense information architecture, precise spatial partitioning, flat elevation, and functional clarity over decorative flair. 

The mood is understated, focused, and reliable. There are no distracting neon glows, dramatic drop shadows, or decorative gradients. Visual weight is communicated strictly through deliberate surface hierarchy, sharp typography contrast, and iconic emerald accents that guide action without fatigue.

## Colors

The color palette is architected around functional zones to maximize legibility and visual compartmentalization:

- **App Wallpaper / Canvas**: `#0B141A` defines the primary conversation canvas behind messages.
- **Structural Chrome (Rail & Sidebars)**: `#111B21` anchors the navigation panels, chat list, and settings panes.
- **Surface Level 1 (Headers & Incoming Bubbles)**: `#202C33` provides clean contrast against both the deep canvas and the sidebar for active headers, cards, and received messages.
- **Sent Accent Bubble**: `#005C4B` establishes immediate visual ownership of outgoing transmissions without overpowering the viewport.
- **Input Fields & Overlays**: `#2A3942` gives interactive text areas a crisp, tactile indentation.
- **Brand Accent & Focus**: `#00A884` acts as the primary interactive green for badges, CTA highlights, and toggle states; `#008F75` serves as its active/hover companion.
- **Information & Meta Indicators**: `#53BDEB` is reserved exclusively for read status ("blue ticks") and active link text.
- **Typography Spectrum**: Primary text (`#E9EDEF`), secondary details and timestamps (`#8696A0`), and inactive/placeholder captions (`#667781`).
- **Dividers & Borders**: Strict `rgba(255, 255, 255, 0.07)` borders delineate zones cleanly without creating visual noise.

## Typography

Typography relies on a crisp, utilitarian rendering of Inter (or system desktop fallbacks). Text sizing reflects authentic desktop client density:

- **Headlines (`headline-lg`, `headline-md`)**: Used sparingly for settings window headers, profile sheets, and modal titles.
- **Conversational Body (`body-lg`, `body-md`)**: `body-lg` (15px) is tuned for primary message reading within chat bubbles, providing optimal rhythm and scanability across paragraph breaks. `body-md` (14px) powers contact names, settings rows, and list previews.
- **Metadata & Timestamps (`label-md`, `label-sm`)**: Pinned inside message bubbles and chat list rows. Timestamps sit at 11px (`label-sm`), rendered in secondary/muted tones to remain subordinate to message content.

## Layout & Spacing

The layout model is an edge-to-edge multi-pane desktop shell with fixed horizontal partitions and fluid message viewports:

- **App Rail (Narrow Nav)**: Fixed 64px width docked to the far left. Houses global switching icons (chats, status, channels, settings) centered along a vertical track.
- **Master Panel (Chat List / Context Tree)**: Fixed or resizable between 320px and 420px (default 380px). No outer margins; zero gutters between structural panes.
- **Detail View (Conversation Canvas)**: Fluid width filling the remaining window viewport. 
- **Message List Rhythm**: Message bubbles utilize `space-xs` (4px) vertical separation for consecutive messages from the same sender, and `space-md` (12px) separation between alternating senders.
- **Internal Padding**: Chat headers maintain a strict 59px vertical height with `space-lg` (16px) horizontal padding. The message compose box uses `space-md` internal vertical padding and `space-lg` edge containment.

## Elevation & Depth

This system intentionally rejects layered shadows in favor of flat planar boundaries:

- **Zero Drop Shadows**: Surfaces are completely flat. Depth is conveyed exclusively by solid color shifts between `#0B141A` (wallpaper), `#111B21` (sidebar), and `#202C33` (headers/dialogs).
- **Hairline Division**: Structural panes are separated by a 1px solid border using `rgba(255, 255, 255, 0.07)`. No heavy bevels or gradients.
- **Context Menus & Floating Toolbars**: Dropdown context menus and pinned reaction pickers use `#233138` with a subtle, non-colored edge border (`rgba(255, 255, 255, 0.1)`) and a tight, low-diffusion ambient shadow (`0 2px 8px rgba(11, 20, 26, 0.4)`).
- **Active / Hover Highlights**: Interactive rows in the chat list register hover states through a clean background tint of `#202C33` with zero transform or elevation shifts.

## Shapes

The geometry balances clean desktop structure with soft conversational containers:

- **Message Bubbles**: Formed with 8px corner radii (`rounded-md`). Grouped consecutive messages retain soft outer corners with subtle corner flattening on consecutive directional sides to indicate conversational grouping.
- **Input Fields & Search Bars**: Search filters and chat input containers use full pill or 8px soft curves to separate text zones from structural blocks.
- **Avatars**: Strict 100% circle clipping across all user avatars and system action buttons.
- **Selection Badges**: Unread count badges are fully pill-shaped (`rounded-full`), scaling horizontally to accommodate multiple digits.

## Components

### Message Bubbles
- **Received**: Background `#202C33`, text `#E9EDEF`, aligned left. Contains integrated timestamp (`#8696A0`) in the bottom-right corner. Max-width spans 65% of the conversation column.
- **Sent**: Background `#005C4B`, text `#E9EDEF`, aligned right. Timestamp (`rgba(255, 255, 255, 0.6)`) positioned adjacent to message status indicators.
- **Delivery Receipts**: Displayed as single tick (sent), double tick (delivered) in `#8696A0`, and double tick (read) in `#53BDEB`.

### Buttons & Icons
- **Action Icons**: Rendered at 20px or 24px in `#8696A0`, transitioning to `#E9EDEF` on hover. No background container unless active.
- **Primary CTAs**: Background `#00A884`, text `#111B21`, font weight 500, flat with no border. Transitions to `#008F75` on hover.
- **Voice Message PTT / Send**: Circular 40px icon button filled with `#00A884`, white glyph, no shadow.

### Chat List Items
- **Structure**: 72px height, containing a 49px circular avatar, primary name (`#E9EDEF`), secondary message snippet (`#8696A0`), timestamp, and unread counter badge.
- **Active State**: Entire item background fills with `#2A3942`.
- **Unread Badge**: Pill container colored in `#00A884`, typography in bold `#111B21` (`label-sm`).

### Input Fields & Search Bars
- **Global Search**: Surface `#202C33`, placeholder `#8696A0`, text `#E9EDEF`, corner radius 8px, 35px height, with inset search icon.
- **Message Compose Box**: Surface `#2A3942`, corner radius 8px, min-height 42px. Placeholder text `#8696A0`. Flanked by attachment and emoji triggers in `#8696A0`.

### Context Menus & Tooltips
- Surface `#233138`, item height 36px, typography 14px `#E9EDEF`. Destructive options tinted `#EA0038`. Active item hover `#182229`.