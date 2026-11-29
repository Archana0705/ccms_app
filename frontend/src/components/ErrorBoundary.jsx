import { Component } from 'react';

// Shows a message instead of a blank page if a screen crashes.
export default class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error('Screen error:', error, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="alert alert-danger m-3" role="alert">
        <strong>Something went wrong on this screen.</strong> Please reload the page.
        <div className="small mt-1">{String(this.state.error.message || this.state.error)}</div>
        <button type="button" className="btn btn-sm btn-outline-danger mt-2" onClick={() => window.location.reload()}>Reload</button>
      </div>
    );
  }
}
