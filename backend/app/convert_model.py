"""Turns the trained resnet50_medic.pth into a small ONNX file.

PyTorch is too large for Vercel; ONNX Runtime isn't. Weights are stored at half
precision (about 47 MB, not 94) and widened again as the model loads, so
answers match the original's. Needs `pip install torch torchvision onnx
onnxruntime onnxscript`, on your own computer only.
"""

from __future__ import annotations

import tempfile
from pathlib import Path


def convert(source: Path, target: Path) -> float:
    """Writes `target`. Returns the largest difference in any probability
    between the two models over a set of test inputs."""
    import numpy as np
    import onnx
    import onnxruntime
    import torch
    from onnx import TensorProto, helper, numpy_helper
    from torch import nn
    from torchvision import models

    from .vision import LABELS

    state = torch.load(source, map_location="cpu", weights_only=True)
    net = models.resnet50(weights=None)
    net.fc = nn.Linear(net.fc.in_features, len(LABELS))
    net.load_state_dict({k: (v.float() if v.is_floating_point() else v) for k, v in state.items()}, strict=True)
    net.eval()

    with tempfile.TemporaryDirectory() as folder:
        full = Path(folder) / "full.onnx"
        torch.onnx.export(net, (torch.zeros(1, 3, 224, 224),), str(full), input_names=["image"],
                          output_names=["scores"], external_data=False, dynamo=True)
        model = onnx.load(str(full))

    widen = []
    for tensor in model.graph.initializer:
        values = numpy_helper.to_array(tensor)
        if tensor.data_type != TensorProto.FLOAT or values.size < 1000 or np.abs(values).max() > 65000:
            continue
        name = tensor.name
        tensor.CopyFrom(numpy_helper.from_array(values.astype(np.float16), f"{name}_half"))
        widen.append(helper.make_node("Cast", [f"{name}_half"], [name], to=TensorProto.FLOAT))
    nodes = list(model.graph.node)
    del model.graph.node[:]
    model.graph.node.extend(widen + nodes)
    onnx.checker.check_model(model)
    data = model.SerializeToString()

    session = onnxruntime.InferenceSession(data, providers=["CPUExecutionProvider"])
    torch.manual_seed(0)
    worst = 0.0
    for scale in (0.0, 0.3, 1.0, 2.0, 1.0, 1.0):
        x = torch.randn(1, 3, 224, 224) * scale
        with torch.no_grad():
            a = torch.softmax(net(x), 1).numpy()
        b = session.run(None, {"image": x.numpy()})[0]
        b = np.exp(b - b.max()) / np.exp(b - b.max()).sum()
        worst = max(worst, float(np.abs(a - b).max()))
    if worst > 0.01:
        raise RuntimeError(f"The small model's answers differ too much ({worst:.3f}). Nothing was written.")
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(data)
    return worst
