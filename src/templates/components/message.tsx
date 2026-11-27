import type { Children } from '@kitajs/html';

export function Message({
  children,
  details,
}: {
  children: Children;
  details?: Children;
}) {
  return (
    <>
      <p>{children}</p>
      {details != null ? <p>{details}</p> : null}
    </>
  );
}
