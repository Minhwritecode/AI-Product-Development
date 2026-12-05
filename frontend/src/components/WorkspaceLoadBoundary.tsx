import { Component, type ReactNode, Suspense } from 'react';

export class WorkspaceLoadBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (this.state.failed) return <section className="screen-message" role="alert">
      <p>Chưa tải được màn hình. Kiểm tra kết nối rồi tải lại.</p>
      <button className="button button-primary" onClick={() => window.location.reload()}>Tải lại trang</button>
    </section>;

    return <Suspense fallback={<p className="screen-message" role="status">Đang tải màn hình…</p>}>{this.props.children}</Suspense>;
  }
}
