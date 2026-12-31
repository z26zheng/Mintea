import { memo } from 'react';
import { filledLeaf, monogram } from '../../assets/mintea-mark.json';

// A small version of the notebook on the desk. This is all decorative.
// Actual features stay in the list, with or without scroll animations.
export const FeatureJournal = memo(function FeatureJournal() {
  return (
    <div className="mt-journal" aria-hidden="true">
      <div className="mt-journal-body">
        <div className="mt-journal-pages">
          <svg viewBox="0 0 140 184" fill="none">
            <path d="M19 30h64" stroke="#203729" strokeWidth="5" strokeLinecap="round" />
            <path d="M17 108H125M17 80H125M17 52H125" stroke="#d3d1ba" strokeDasharray="4 2" />
            <path d="M17 96L31 84L40 87L56 74L76 89L95 60L108 65L124 47V108H17Z" fill="#c1dfaf" />
            <path d="M17 96L31 84L40 87L56 74L76 89L95 60L108 65L124 47" stroke="#39794a" strokeWidth="3" />
            <circle cx="124" cy="47" r="4" fill="#255433" />
            <path d="M19 132h46m40 0h18M19 146h59m30 0h15M19 160h49m30 0h25" stroke="#beae84" strokeWidth="4" strokeLinecap="round" />
          </svg>
        </div>
        <div className="mt-journal-leaf">
          <div className="mt-journal-paper">
            <svg viewBox="0 0 140 184" fill="none">
              <circle cx="70" cy="68" r="36" stroke="#e1e3bd" strokeWidth="14" />
              <circle cx="70" cy="68" r="36" pathLength="100" stroke="#438149" strokeWidth="14"
                strokeDasharray="57 100" transform="rotate(-90 70 68)" />
              <circle cx="70" cy="68" r="36" pathLength="100" stroke="#c1823f" strokeWidth="14"
                strokeDasharray="22 100" transform="rotate(120 70 68)" />
              <path d="M23 138h90M23 153h68" stroke="#d5c79e" strokeWidth="6" strokeLinecap="round" />
            </svg>
          </div>
          <div className="mt-journal-verso">
            <svg viewBox="0 0 140 184" fill="none">
              <path d="M20 35h86M20 51h47" stroke="#388060" strokeWidth="5" strokeLinecap="round" />
              {['#c98041', '#679458', '#cbb768', '#27664c'].map((color, i) => (
                <g key={color} transform={'translate(20 ' + (80 + 23 * i) + ')'}>
                  <circle r="5" cx="5" fill={color} />
                  <path d="M20 0H56M77 0h20" stroke="#c0b696" strokeLinecap="round" strokeWidth="4" />
                </g>
              ))}
            </svg>
          </div>
        </div>
        <div className="mt-journal-cover">
          <div className="mt-journal-leather">
            <svg viewBox="0 0 140 184" fill="none" stroke="currentColor">
              <rect x="13" y="7" width="120" height="170" rx="6" strokeDasharray="2 1.8" opacity=".66" />
              <g transform="translate(39 56) scale(1.06)" strokeLinecap="round" strokeLinejoin="round">
                <path d={monogram.path} strokeWidth={monogram.width} />
                <path d={filledLeaf} fill="currentColor" stroke="none" />
              </g>
              <path d="M50 122h46M59 127h28" strokeWidth="1.2" />
            </svg>
          </div>
          <div className="mt-journal-lining">
            <svg viewBox="0 0 140 184" fill="none" stroke="#efd08c">
              <path d="M0 86 140 128V184H0Z" fill="#31563e" />
              <path d="M5 94 135 133V178H5Z" strokeDasharray="2 2" />
            </svg>
          </div>
        </div>
      </div>
    </div>
  );
});
