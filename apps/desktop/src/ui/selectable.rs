// Text the window-wide selection can pick up, like the web's selectable message text. gpui-kit's
// `SelectableText` only takes highlights; this wraps any text element (our `InteractiveText` with
// its fonts, links and spoilers) given the `TextLayout` it draws.
use gpui_kit::{
    base::{TextSelectionHandle, TextSelectionRegistration, TextSelectionRun, Theme},
    *,
};

pub struct Selectable<E> {
    id: ElementId,
    text: SharedString,
    layout: TextLayout,
    child: E,
}

/// `child` must draw `text` with `layout`, e.g. a `StyledText`'s `layout()` taken before wrapping.
pub fn selectable<E: Element>(
    id: impl Into<ElementId>,
    text: impl Into<SharedString>,
    layout: TextLayout,
    child: E,
) -> Selectable<E> {
    Selectable {
        id: id.into(),
        text: text.into(),
        layout,
        child,
    }
}

struct Owned {
    handle: TextSelectionHandle,
    _refresh: Subscription,
}

impl<E: Element> IntoElement for Selectable<E> {
    type Element = Self;

    fn into_element(self) -> Self {
        self
    }
}

impl<E: Element> Element for Selectable<E> {
    type RequestLayoutState = (TextSelectionHandle, E::RequestLayoutState);
    type PrepaintState = E::PrepaintState;

    fn id(&self) -> Option<ElementId> {
        Some(self.id.clone())
    }

    fn source_location(&self) -> Option<&'static std::panic::Location<'static>> {
        None
    }

    fn request_layout(
        &mut self,
        id: Option<&GlobalElementId>,
        inspector_id: Option<&InspectorElementId>,
        window: &mut Window,
        cx: &mut App,
    ) -> (LayoutId, Self::RequestLayoutState) {
        let text = self.text.clone();
        let handle = window.with_element_state(id.unwrap(), |owned: Option<Owned>, window| {
            let owned = owned.unwrap_or_else(|| {
                let handle = TextSelectionHandle::new(text, cx);
                let refresh = handle.refresh_window_on_change(window, cx);
                Owned {
                    handle,
                    _refresh: refresh,
                }
            });
            (owned.handle.clone(), owned)
        });
        handle.set_fallback_copy_text(self.text.to_string(), cx);
        let (layout_id, state) = self.child.request_layout(id, inspector_id, window, cx);
        (layout_id, (handle, state))
    }

    fn prepaint(
        &mut self,
        id: Option<&GlobalElementId>,
        inspector_id: Option<&InspectorElementId>,
        bounds: Bounds<Pixels>,
        (handle, state): &mut Self::RequestLayoutState,
        window: &mut Window,
        cx: &mut App,
    ) -> Self::PrepaintState {
        let prepaint = self
            .child
            .prepaint(id, inspector_id, bounds, state, window, cx);
        let hitbox = window.insert_hitbox(bounds, HitboxBehavior::Normal);
        let registration = TextSelectionRegistration::new(hitbox, bounds)
            .with_text_bounds(vec![bounds])
            .with_rendered_element(handle, window, cx);
        handle.register(registration, window, cx);
        prepaint
    }

    fn paint(
        &mut self,
        id: Option<&GlobalElementId>,
        inspector_id: Option<&InspectorElementId>,
        bounds: Bounds<Pixels>,
        (handle, state): &mut Self::RequestLayoutState,
        prepaint: &mut Self::PrepaintState,
        window: &mut Window,
        cx: &mut App,
    ) {
        let projection = handle.update_runs(
            &[TextSelectionRun::new(
                self.text.clone(),
                self.layout.clone(),
                bounds,
            )],
            cx,
        );
        let color = Theme::global(cx).tokens.colors.selection;
        let line_height = self.layout.line_height();
        for range in projection.ranges().iter().flatten() {
            let (Some(start), Some(end)) = (
                self.layout.position_for_index(range.start),
                self.layout.position_for_index(range.end),
            ) else {
                continue;
            };
            let mut quads = vec![];
            if start.y == end.y {
                quads.push(Bounds::from_corners(
                    start,
                    point(end.x, end.y + line_height),
                ));
            } else {
                quads.push(Bounds::from_corners(
                    start,
                    point(bounds.right(), start.y + line_height),
                ));
                if end.y > start.y + line_height {
                    quads.push(Bounds::from_corners(
                        point(bounds.left(), start.y + line_height),
                        point(bounds.right(), end.y),
                    ));
                }
                quads.push(Bounds::from_corners(
                    point(bounds.left(), end.y),
                    point(end.x, end.y + line_height),
                ));
            }
            for quad in quads {
                window.paint_quad(fill(quad, color));
            }
        }
        self.child
            .paint(id, inspector_id, bounds, state, prepaint, window, cx);
    }
}
