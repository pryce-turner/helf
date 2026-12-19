#ifndef DRINKS_MODEL_LISTENER_HPP
#define DRINKS_MODEL_LISTENER_HPP

#include "Commands.hpp"

/** Events the Model raises towards the screen. */
class ModelListener
{
public:
    virtual ~ModelListener() = default;
    /// The service's summary, after every request.
    virtual void onState(const CustomMessage::State& state) = 0;
    /// The estimate over the session, after every State.
    virtual void onCurve(const CustomMessage::Curve& curve) = 0;
    /// Another screen is in front: stop anything paced by the clock.
    virtual void onSuspend() {}
    /// Back in front.
    virtual void onResume() {}
};

#endif // DRINKS_MODEL_LISTENER_HPP
