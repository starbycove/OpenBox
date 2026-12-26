//! Draws the OpenBox menu bar item in the middle of the menu bar.
//!
//! macOS has no API for placing a status item, so this mode collapses the real status
//! item to zero width and shows a small borderless panel over the centre of each menu
//! bar instead. The collapsed item stays alive on purpose: its button is the only public
//! source for whether the menu bar text is currently light or dark, which depends on the
//! wallpaper rather than the system theme.

use crate::tray_clock::{TrayClockDisplay, TRAY_ICON_ID};
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, Bool};
use objc2::{define_class, msg_send, sel, MainThreadMarker, MainThreadOnly};
use objc2_app_kit::{
    NSAppearanceCustomization, NSBackingStoreType, NSButton, NSCellImagePosition, NSColor, NSEvent,
    NSFont, NSFontWeightRegular, NSImage, NSPanel, NSScreen, NSStatusBar, NSStatusWindowLevel,
    NSView, NSWindowCollectionBehavior, NSWindowStyleMask,
};
use objc2_foundation::{NSNotification, NSNotificationCenter, NSPoint, NSRect, NSSize, NSString};
use std::cell::RefCell;
use std::sync::OnceLock;

const STRIP_HORIZONTAL_PADDING: f64 = 8.0;
const NOTCH_GAP: f64 = 4.0;

/// A rectangle in logical points with a top-left origin, as Tauri positions windows.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ScreenRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// Where a click landed: the strip itself and the usable area of its screen.
#[derive(Debug, Clone, Copy)]
pub struct StripAnchor {
    pub strip: ScreenRect,
    pub work_area: ScreenRect,
}

#[derive(Clone, Copy)]
pub struct Handlers {
    pub on_click: fn(&tauri::AppHandle, StripAnchor),
    pub on_right_click: fn(&tauri::AppHandle),
}

struct Strip {
    panel: Retained<NSPanel>,
    button: Retained<NSButton>,
    hit_view: Retained<StripView>,
}

#[derive(Default)]
struct CenterState {
    display: Option<TrayClockDisplay>,
    probe: Option<Retained<ProbeView>>,
    strips: Vec<Strip>,
}

/// Kept apart from `STATE`: AppKit can call back into the views while `STATE` is borrowed.
static CALLBACKS: OnceLock<(tauri::AppHandle, Handlers)> = OnceLock::new();

thread_local! {
    // AppKit objects live on the main thread only.
    static STATE: RefCell<CenterState> = RefCell::new(CenterState::default());
}

define_class!(
    /// Transparent view over the strip that receives its clicks.
    #[unsafe(super(NSView))]
    #[thread_kind = MainThreadOnly]
    #[name = "OpenBoxCenterStripView"]
    struct StripView;

    impl StripView {
        #[unsafe(method(acceptsFirstMouse:))]
        fn accepts_first_mouse(&self, _event: Option<&NSEvent>) -> Bool {
            Bool::YES
        }

        #[unsafe(method(mouseDown:))]
        fn mouse_down(&self, _event: &NSEvent) {}

        #[unsafe(method(mouseUp:))]
        fn mouse_up(&self, _event: &NSEvent) {
            self.click();
        }

        /// Action of the button underneath, which VoiceOver presses directly.
        #[unsafe(method(pressStrip:))]
        fn press_strip(&self, _sender: Option<&AnyObject>) {
            self.click();
        }

        #[unsafe(method(rightMouseDown:))]
        fn right_mouse_down(&self, _event: &NSEvent) {
            if let Some((app, handlers)) = CALLBACKS.get() {
                (handlers.on_right_click)(app);
            }
        }
    }
);

impl StripView {
    fn new(mtm: MainThreadMarker) -> Retained<Self> {
        let this = Self::alloc(mtm).set_ivars(());
        unsafe { msg_send![super(this), initWithFrame: NSRect::ZERO] }
    }

    fn click(&self) {
        let Some(anchor) = self.anchor() else { return };
        if let Some((app, handlers)) = CALLBACKS.get() {
            (handlers.on_click)(app, anchor);
        }
    }

    fn anchor(&self) -> Option<StripAnchor> {
        let window = self.window()?;
        let screen = window.screen()?;
        let primary_height = primary_screen_height(self.mtm())?;
        Some(StripAnchor {
            strip: to_top_left(window.frame(), primary_height),
            work_area: to_top_left(screen.visibleFrame(), primary_height),
        })
    }
}

define_class!(
    /// Invisible child of the collapsed status item that reports menu bar appearance
    /// changes, and also observes display changes.
    #[unsafe(super(NSView))]
    #[thread_kind = MainThreadOnly]
    #[name = "OpenBoxMenuBarProbeView"]
    struct ProbeView;

    impl ProbeView {
        #[unsafe(method(viewDidChangeEffectiveAppearance))]
        fn appearance_changed(&self) {
            schedule_refresh();
        }

        #[unsafe(method(screensChanged:))]
        fn screens_changed(&self, _notification: &NSNotification) {
            schedule_refresh();
        }
    }
);

impl ProbeView {
    fn new(mtm: MainThreadMarker) -> Retained<Self> {
        let this = Self::alloc(mtm).set_ivars(());
        unsafe { msg_send![super(this), initWithFrame: NSRect::ZERO] }
    }
}

/// Re-applies the last display on the next main-loop turn, outside AppKit's callback.
fn schedule_refresh() {
    let Some((app, _)) = CALLBACKS.get() else {
        return;
    };
    std::thread::spawn(move || {
        let app_for_main = app.clone();
        let _ = app.run_on_main_thread(move || {
            let display = STATE.with(|s| s.borrow().display.clone());
            if let (Some(display), Some(tray)) = (display, app_for_main.tray_by_id(TRAY_ICON_ID)) {
                apply(&tray, &display);
            }
        });
    });
}

fn primary_screen_height(mtm: MainThreadMarker) -> Option<f64> {
    NSScreen::screens(mtm)
        .firstObject()
        .map(|s| s.frame().size.height)
}

/// Converts an AppKit bottom-left rect to top-left coordinates.
fn to_top_left(rect: NSRect, primary_height: f64) -> ScreenRect {
    ScreenRect {
        x: rect.origin.x,
        y: primary_height - rect.origin.y - rect.size.height,
        width: rect.size.width,
        height: rect.size.height,
    }
}

/// Left edge of the strip: centred, or just right of the notch where one covers the centre.
fn strip_left(screen_x: f64, screen_width: f64, strip_width: f64, notch_right: Option<f64>) -> f64 {
    match notch_right {
        Some(right) => right + NOTCH_GAP,
        None => (screen_x + (screen_width - strip_width) / 2.0).round(),
    }
}

/// Registers click handlers. Call once, before the first `apply`.
pub fn init(app: tauri::AppHandle, handlers: Handlers) {
    let _ = CALLBACKS.set((app, handlers));
}

/// Shows or hides the centred strip to match `display`. Main thread only.
pub fn apply(tray: &tauri::tray::TrayIcon, display: &TrayClockDisplay) {
    let display = display.clone();
    let _ = tray.with_inner_tray_icon(move |inner| {
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        let Some(item) = inner.ns_status_item() else {
            return;
        };
        let Some(status_button) = item.button(mtm) else {
            return;
        };

        if !display.centered {
            let was_centered = STATE.with(|s| {
                let mut state = s.borrow_mut();
                let was = state.display.as_ref().is_some_and(|d| d.centered);
                state.display = Some(display.clone());
                for strip in state.strips.drain(..) {
                    strip.panel.orderOut(None);
                }
                was
            });
            if was_centered {
                // NSVariableStatusItemLength
                item.setLength(-1.0);
            }
            return;
        }

        status_button.setImagePosition(NSCellImagePosition::NoImage);
        item.setLength(0.0);

        STATE.with(|s| {
            let mut state = s.borrow_mut();
            state.display = Some(display.clone());

            if state.probe.is_none() {
                let probe = ProbeView::new(mtm);
                status_button.addSubview(&probe);
                let observer: &AnyObject = &probe;
                // SAFETY: the selector exists on ProbeView, which lives for the whole process.
                unsafe {
                    NSNotificationCenter::defaultCenter().addObserver_selector_name_object(
                        observer,
                        sel!(screensChanged:),
                        Some(&NSString::from_str(
                            "NSApplicationDidChangeScreenParametersNotification",
                        )),
                        None,
                    );
                }
                state.probe = Some(probe);
            }

            let screens = NSScreen::screens(mtm);
            while state.strips.len() > screens.len() {
                if let Some(strip) = state.strips.pop() {
                    strip.panel.orderOut(None);
                }
            }
            while state.strips.len() < screens.len() {
                state.strips.push(Strip::new(mtm));
            }

            let image = status_button.image();
            let appearance = status_button.effectiveAppearance();
            // An explicit color: AppKit greys out a button's label in a non-key window.
            let text_color = if appearance.name().to_string().contains("Dark") {
                NSColor::whiteColor()
            } else {
                NSColor::blackColor()
            };
            for (strip, screen) in state.strips.iter().zip(screens.iter()) {
                strip.panel.setAppearance(Some(&appearance));
                strip.button.setContentTintColor(Some(&text_color));
                strip.update(&display, image.as_deref(), &screen);
            }
        });
    });
}

impl Strip {
    fn new(mtm: MainThreadMarker) -> Self {
        let panel = NSPanel::initWithContentRect_styleMask_backing_defer(
            NSPanel::alloc(mtm),
            NSRect::ZERO,
            NSWindowStyleMask::Borderless | NSWindowStyleMask::NonactivatingPanel,
            NSBackingStoreType::Buffered,
            false,
        );
        // SAFETY: `Retained` owns the panel, so AppKit must not release it on close.
        unsafe { panel.setReleasedWhenClosed(false) };
        panel.setLevel(NSStatusWindowLevel);
        panel.setOpaque(false);
        panel.setBackgroundColor(Some(&NSColor::clearColor()));
        panel.setHasShadow(false);
        panel.setHidesOnDeactivate(false);
        panel.setAllowsToolTipsWhenApplicationIsInactive(true);
        // No FullScreenAuxiliary: the strip disappears with the menu bar in full screen.
        panel.setCollectionBehavior(
            NSWindowCollectionBehavior::CanJoinAllSpaces
                | NSWindowCollectionBehavior::Stationary
                | NSWindowCollectionBehavior::IgnoresCycle,
        );

        let button = NSButton::new(mtm);
        button.setBordered(false);
        button.setImageHugsTitle(true);
        let size = NSFont::menuBarFontOfSize(0.0).pointSize();
        // SAFETY: `NSFontWeightRegular` is an immutable AppKit extern constant.
        let font =
            NSFont::monospacedDigitSystemFontOfSize_weight(size, unsafe { NSFontWeightRegular });
        button.setFont(Some(&font));

        let hit_view = StripView::new(mtm);
        // SAFETY: `Strip` keeps the target alive, and StripView implements the selector.
        unsafe {
            button.setTarget(Some(&hit_view));
            button.setAction(Some(sel!(pressStrip:)));
        }
        if let Some(content) = panel.contentView() {
            content.addSubview(&button);
            content.addSubview(&hit_view);
        }
        Self {
            panel,
            button,
            hit_view,
        }
    }

    fn update(&self, display: &TrayClockDisplay, image: Option<&NSImage>, screen: &NSScreen) {
        self.button.setImage(image);
        self.button.setTitle(&NSString::from_str(&display.title));
        self.button.setImagePosition(if display.enabled {
            NSCellImagePosition::ImageRight
        } else {
            NSCellImagePosition::ImageOnly
        });
        self.hit_view
            .setToolTip(Some(&NSString::from_str(&display.tooltip)));

        let frame = screen.frame();
        let visible = screen.visibleFrame();
        let top = frame.origin.y + frame.size.height;
        let menu_bar_height = (top - visible.origin.y - visible.size.height)
            .max(NSStatusBar::systemStatusBar().thickness());
        let content = self.button.sizeThatFits(NSSize::new(f64::MAX, menu_bar_height));
        let width = (content.width + STRIP_HORIZONTAL_PADDING * 2.0).ceil();
        let notch_right = (screen.safeAreaInsets().top > 0.0)
            .then(|| screen.auxiliaryTopRightArea().origin.x)
            .filter(|x| *x > 0.0);
        let x = strip_left(frame.origin.x, frame.size.width, width, notch_right);

        let bounds = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(width, menu_bar_height));
        self.panel.setFrame_display(
            NSRect::new(NSPoint::new(x, top - menu_bar_height), bounds.size),
            true,
        );
        self.button.setFrame(bounds);
        self.hit_view.setFrame(bounds);
        self.panel.orderFrontRegardless();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn centers_on_each_screen_and_avoids_the_notch() {
        assert_eq!(strip_left(0.0, 2560.0, 140.0, None), 1210.0);
        // A second display to the left has a negative origin.
        assert_eq!(strip_left(-1920.0, 1920.0, 120.0, None), -1020.0);
        assert_eq!(strip_left(0.0, 1512.0, 140.0, Some(848.0)), 852.0);
    }

    #[test]
    fn flips_appkit_rects_to_top_left() {
        let strip = NSRect::new(NSPoint::new(1210.0, 1409.0), NSSize::new(140.0, 31.0));
        assert_eq!(
            to_top_left(strip, 1440.0),
            ScreenRect {
                x: 1210.0,
                y: 0.0,
                width: 140.0,
                height: 31.0
            }
        );
    }
}
