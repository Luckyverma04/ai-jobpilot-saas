/** Only fixed event names and public views can leave this module. */
export function track(event: 'view', props: { page: 'demo' | 'landing' | 'help' }) {
  if (
    import.meta.env.VITE_ANALYTICS_ENABLED !== 'true' ||
    navigator.doNotTrack === '1' ||
    !['demo', 'landing', 'help'].includes(props.page)
  )
    return;
  window.dispatchEvent(new CustomEvent('jobpilot:view', { detail: { event, page: props.page } }));
}
