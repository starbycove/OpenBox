//! Place the Windows tray popover next to the notification-area icon.

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TrayRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

pub fn compute_windows_tray_popover_position(
    click: (f64, f64),
    tray_rect: TrayRect,
    win_size: (f64, f64),
    work_area: Option<TrayRect>,
) -> (f64, f64) {
    let win_w = win_size.0.max(1.0);
    let win_h = win_size.1.max(1.0);
    let anchor_x = if tray_rect.width > 0.0 {
        tray_rect.x + tray_rect.width / 2.0
    } else {
        click.0
    };
    let anchor_top = if tray_rect.height > 0.0 {
        tray_rect.y
    } else {
        click.1
    };
    let anchor_bottom = if tray_rect.height > 0.0 {
        tray_rect.y + tray_rect.height
    } else {
        click.1
    };

    let place_below = work_area
        .map(|work| anchor_top < work.y + work.height * 0.3)
        .unwrap_or(false);
    let mut x = anchor_x - win_w / 2.0;
    let mut y = if place_below {
        anchor_bottom + 8.0
    } else {
        anchor_top - win_h - 8.0
    };

    if let Some(work) = work_area {
        let min_x = work.x + 8.0;
        let max_x = (work.x + work.width - win_w - 8.0).max(min_x);
        // The 8px gap is already measured from the icon. Vertical clamp stays
        // on the work-area edge so a top taskbar does not add a second gap.
        let min_y = work.y;
        let max_y = (work.y + work.height - win_h).max(min_y);
        x = x.clamp(min_x, max_x);
        y = y.clamp(min_y, max_y);
    }
    (x, y)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sits_above_a_bottom_taskbar_icon() {
        let work = TrayRect {
            x: 0.0,
            y: 0.0,
            width: 1920.0,
            height: 1040.0,
        };
        let tray = TrayRect {
            x: 1800.0,
            y: 1000.0,
            width: 40.0,
            height: 40.0,
        };
        let (x, y) = compute_windows_tray_popover_position((1820.0, 1020.0), tray, (380.0, 560.0), Some(work));
        assert_eq!(x, 1920.0 - 380.0 - 8.0);
        assert_eq!(y, 1000.0 - 560.0 - 8.0);
    }

    #[test]
    fn sits_below_a_top_taskbar_icon() {
        let work = TrayRect {
            x: 0.0,
            y: 48.0,
            width: 1440.0,
            height: 860.0,
        };
        let tray = TrayRect {
            x: 700.0,
            y: 0.0,
            width: 40.0,
            height: 40.0,
        };
        let (x, y) = compute_windows_tray_popover_position((720.0, 20.0), tray, (380.0, 560.0), Some(work));
        assert_eq!(x, 720.0 - 190.0);
        assert_eq!(y, 48.0);
    }
}
