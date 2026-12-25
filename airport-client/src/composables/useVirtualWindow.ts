import { computed, onBeforeUnmount, ref, toValue, watch, type MaybeRefOrGetter, type Ref } from "vue";
import { virtualWindow } from "../lib/virtual-window";

/** Scroll events are coalesced once per frame, and the listener and the resize observer are
 * released when the page unmounts. */
export function useVirtualWindow(
  viewport: Ref<HTMLElement | undefined>,
  count: MaybeRefOrGetter<number>,
  rowHeight: MaybeRefOrGetter<number>,
  headerHeight = 0
) {
  const top = ref(0),
    height = ref(400);
  let frame = 0;
  const measure = () => {
    frame = 0;
    top.value = Math.max(0, (viewport.value?.scrollTop ?? 0) - headerHeight);
    height.value = Math.max(1, (viewport.value?.clientHeight ?? 400) - headerHeight);
  };
  const onScroll = () => {
    if (!frame) frame = requestAnimationFrame(measure);
  };
  const stop = watch(
    viewport,
    (element, _, cleanup) => {
      if (!element) return;
      const observer = new ResizeObserver(onScroll);
      observer.observe(element);
      element.addEventListener("scroll", onScroll, { passive: true });
      measure();
      cleanup(() => {
        observer.disconnect();
        element.removeEventListener("scroll", onScroll);
      });
    },
    { flush: "post" }
  );
  const range = computed(() => virtualWindow(toValue(count), top.value, height.value, toValue(rowHeight)));
  function reset() {
    if (viewport.value) viewport.value.scrollTop = 0;
    measure();
  }
  onBeforeUnmount(() => {
    stop();
    cancelAnimationFrame(frame);
  });
  return { range, reset };
}
