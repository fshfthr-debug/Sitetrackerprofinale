import React from 'react';
import SiteTrackerProLogo from './SiteTrackerProLogo';

// Draws the inline SiteTrackerPro SVG mark. If the browser cannot build SVG
// elements, or the SVG fails to render, the original PNG artwork is used
// instead so the brand mark is never missing.
export default class LogoWithFallback extends React.Component {
  constructor(props) {
    super(props);
    this.state = { usePng: false };
  }

  static getDerivedStateFromError() {
    return { usePng: true };
  }

  componentDidMount() {
    if (typeof window !== 'undefined' && (typeof window.SVGElement === 'undefined' || typeof document.createElementNS !== 'function')) {
      this.setState({ usePng: true });
    }
  }

  render() {
    const { fallbackSrc, className = '', alt = '', ...logoProps } = this.props;
    if (this.state.usePng) {
      return (
        <img
          className={className}
          src={fallbackSrc}
          alt={alt}
          aria-hidden={alt ? undefined : 'true'}
          draggable="false"
        />
      );
    }
    return <SiteTrackerProLogo className={className} decorative {...logoProps} />;
  }
}
