// Same pin silhouette as the Civic Spaces mark, with sound bars for listening.
// A stand-in until design supplies a Listening icon.
export function ListeningIcon({ className = '' }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden className={className}>
      <path
        className="fill-brand dark:fill-brand-light"
        d="M16 30.5C16 30.5 4.5 20 4.5 12.5C4.5 6.149 9.649 1 16 1C22.351 1 27.5 6.149 27.5 12.5C27.5 20 16 30.5 16 30.5Z"
      />
      <g className="fill-brand-yellow">
        <rect x="9.25" y="10" width="2.5" height="5" rx="1.25" />
        <rect x="13.25" y="7" width="2.5" height="11" rx="1.25" />
        <rect x="17.25" y="8.5" width="2.5" height="8" rx="1.25" />
        <rect x="21.25" y="10.75" width="2.5" height="3.5" rx="1.25" />
      </g>
    </svg>
  );
}
