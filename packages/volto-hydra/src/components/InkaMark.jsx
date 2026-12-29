import React from 'react';

/**
 * Inka's mark: four blocks in a grid (the same drawing as
 * examples/nuxt-blog-starter/public/inka-mark.svg). It takes the colour of
 * the text around it. The rail draws the same shape in CSS (shell.css).
 */
const InkaMark = ({ size = 24, className, title }) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 32 32"
    width={size}
    height={size}
    fill="none"
    stroke="currentColor"
    strokeLinejoin="round"
    className={className}
    role={title ? 'img' : undefined}
    aria-label={title}
    aria-hidden={title ? undefined : true}
  >
    <rect x="2.6" y="2.6" width="26.8" height="26.8" strokeWidth="1.6" />
    <path d="M16 2.6 V29.4 M2.6 16 H29.4" strokeWidth="1.6" />
    <g strokeWidth="1.3">
      <path d="M7.1 5.9 H11.6 L13 7.3 V11.7 L11.6 13.1 H7.1 L5.7 11.7 V7.3 Z" />
      <path d="M20.4 5.9 H24.9 L26.3 7.3 V11.7 L24.9 13.1 H20.4 L19 11.7 V7.3 Z" />
      <path d="M7.1 18.9 H11.6 L13 20.3 V24.7 L11.6 26.1 H7.1 L5.7 24.7 V20.3 Z" />
      <path d="M20.4 18.9 H24.9 L26.3 20.3 V24.7 L24.9 26.1 H20.4 L19 24.7 V20.3 Z" />
    </g>
  </svg>
);

export default InkaMark;
